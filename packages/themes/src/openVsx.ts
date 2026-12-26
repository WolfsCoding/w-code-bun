import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
// The search, its limits and the accepted licenses follow T3 Code apps/web/src/openVsxThemes.ts.
import { parseJsonc, type ImportedTheme } from "./files";
import { parseVsix } from "./vsix";

export const themeSorts = ["downloadCount", "rating", "timestamp", "relevance"] as const;
export type ThemeSort = (typeof themeSorts)[number];
/** An extension with color themes on Open VSX. */
export type ThemeExtension = {
  /** Its publisher and name, as in `dracula-theme.theme-dracula`. */
  id: string;
  version: string;
  name: string;
  publisher: string;
  description: string;
  downloads: number;
  icon?: string;
  source?: string;
};

const maxAnswer = 512 * 1024;
const maxPackage = 20 * 1024 * 1024;
const licenses = /^(0BSD|Apache-2\.0|BSD-2-Clause|BSD-3-Clause|CC0-1\.0|ISC|MIT|MPL-2\.0|Unlicense)$/i;
const part = /^[\w$~+-]{1,200}$/;
const versionPattern = /^\d[\w.+-]{0,100}$/;

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

function webAddress(value: unknown) {
  const url = URL.parse(text(isRecord(value) ? value.url : value).replace(/^git\+/, ""));
  return url?.protocol === "https:" && !url.username && !url.password ? url.href : undefined;
}

export class RegistryError extends Error {
  readonly _tag = "RegistryError";
}
const unavailable = () => new RegistryError("Open VSX is not available right now.");
const unreachable = () => new RegistryError("Could not reach Open VSX.");

export class ThemeRegistry extends Context.Service<
  ThemeRegistry,
  {
    origin: string;
    read: (path: string, limit: number, seconds?: number) => Effect.Effect<Buffer, RegistryError>;
  }
>()("@w-code/themes/ThemeRegistry") {}

export function registryLayer(origin: string) {
  function read(path: string, limit: number, seconds = 10) {
    return Effect.gen(function* () {
      const response = yield* Effect.tryPromise({
        try: (signal) => fetch(origin + path, { signal }),
        catch: unreachable,
      });
      if (!response.ok) {
        if (response.body) yield* Effect.ignore(Effect.tryPromise(() => response.body!.cancel()));
        return yield* Effect.fail(unavailable());
      }
      if (!response.body) return Buffer.alloc(0);
      const body = response.body;
      return yield* Effect.acquireUseRelease(
        Effect.sync(() => body.getReader()),
        (reader) =>
          Effect.gen(function* () {
            const chunks: Uint8Array[] = [];
            let size = 0;
            while (true) {
              const chunk = yield* Effect.tryPromise({ try: () => reader.read(), catch: unreachable });
              if (chunk.done) return Buffer.concat(chunks);
              size += chunk.value.byteLength;
              if (size > limit)
                return yield* Effect.fail(new RegistryError("That theme extension is too large."));
              chunks.push(chunk.value);
            }
          }),
        (reader) =>
          Effect.tryPromise(() => reader.cancel()).pipe(
            Effect.ignore,
            Effect.ensuring(Effect.sync(() => reader.releaseLock())),
          ),
      );
    }).pipe(
      Effect.timeoutOrElse({
        duration: seconds * 1000,
        orElse: () => Effect.fail(new RegistryError("Open VSX took too long to respond.")),
      }),
    );
  }
  return Layer.succeed(ThemeRegistry, { origin, read });
}

const files = (publisher: string, name: string, version: string) =>
  `/api/${[publisher, name, version].map(encodeURIComponent).join("/")}/file/`;

/** The search also finds icon themes. Only the manifest says what an extension brings. */
const extension = Effect.fn("OpenVsx.manifest")(function* (found: unknown) {
  const { read, origin } = yield* ThemeRegistry;
  if (!isRecord(found)) return [];
  const [publisher, name, version] = [found.namespace, found.name, found.version].map(text);
  if (!part.test(publisher) || !part.test(name) || !versionPattern.test(version)) return [];

  const bytes = yield* read(files(publisher, name, version) + "package.json", maxAnswer);
  const manifest = yield* Effect.try({ try: () => parseJsonc(bytes.toString()), catch: unavailable });
  if (!isRecord(manifest) || !licenses.test(text(manifest.license))) return [];
  const { contributes } = manifest;
  if (!isRecord(contributes) || !Array.isArray(contributes.themes) || !contributes.themes.length)
    return [];
  const icon = text(isRecord(found.files) && found.files.icon);
  const source = webAddress(manifest.repository) ?? webAddress(manifest.homepage);
  return [
    {
      id: publisher + "." + name,
      version,
      name: text(found.displayName) || name,
      publisher,
      description: text(found.description),
      downloads: typeof found.downloadCount === "number" ? found.downloadCount : 0,
      ...(icon.startsWith(origin + "/") ? { icon } : {}),
      ...(source ? { source } : {}),
    },
  ];
});

export const searchThemes = Effect.fn("OpenVsx.search")(function* (query: string, sortBy: ThemeSort) {
  if (typeof query !== "string" || !query.trim() || query.length > 200)
    return yield* Effect.fail(new RegistryError("Enter a shorter search."));
  if (!themeSorts.includes(sortBy)) return yield* Effect.fail(new RegistryError("Unknown order"));
  const { read } = yield* ThemeRegistry;
  const asked = new URLSearchParams({
    query: query.trim(),
    category: "Themes",
    sortBy,
    sortOrder: "desc",
    size: "16",
  });

  const found = yield* read("/api/-/search?" + asked, maxAnswer);
  const answer: unknown = yield* Effect.try({
    try: () => JSON.parse(found.toString()),
    catch: unavailable,
  });
  if (!isRecord(answer) || !Array.isArray(answer.extensions)) return yield* Effect.fail(unavailable());
  const results = yield* Effect.forEach(
    answer.extensions.slice(0, 16),
    (item) => Effect.result(extension(item)),
    { concurrency: 16 },
  );
  const first = results[0];
  if (first && Result.isFailure(first) && results.every(Result.isFailure))
    return yield* Effect.fail(first.failure);
  return results.flatMap((item) => (Result.isSuccess(item) ? item.success : []));
});

export const downloadThemes = Effect.fn("OpenVsx.download")(function* (id: string, version: string) {
  const { read } = yield* ThemeRegistry;
  const [publisher = "", name = "", ...rest] = String(id).split(".");
  if (!part.test(publisher) || !part.test(name) || rest.length || !versionPattern.test(version))
    return yield* Effect.fail(new RegistryError("Unknown theme extension"));
  const file = `${files(publisher, name, version)}${encodeURIComponent(`${id}-${version}`)}`;

  const [archive, checksum] = yield* Effect.all(
    [read(file + ".vsix", maxPackage, 60), read(file + ".sha256", 256)],
    { concurrency: 2 },
  );
  const expected = checksum.toString().trim().split(/\s/)[0].toLowerCase();
  if (new Bun.CryptoHasher("sha256").update(archive).digest("hex") !== expected)
    return yield* Effect.fail(new RegistryError("That download is damaged. Try again."));
  const themes = yield* Effect.try({
    try: () => parseVsix(archive),
    catch: () => new RegistryError("That extension package could not be opened."),
  });
  if (!themes.length)
    return yield* Effect.fail(new RegistryError("That extension has no color theme this app can read."));
  return themes;
});

/** Finds and downloads themes. `origin` is the address of the registry. */
export function openVsx(origin = "https://open-vsx.org") {
  const layer = registryLayer(origin);
  return {
    search: (query: string, sortBy: ThemeSort): Promise<ThemeExtension[]> =>
      Effect.runPromise(searchThemes(query, sortBy).pipe(Effect.provide(layer))),
    themes: (id: string, version: string): Promise<ImportedTheme[]> =>
      Effect.runPromise(downloadThemes(id, version).pipe(Effect.provide(layer))),
  };
}
