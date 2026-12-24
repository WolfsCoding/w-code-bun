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

/** Finds and downloads themes. `origin` is the address of the registry. */
export function openVsx(origin = "https://open-vsx.org") {
  async function read(path: string, limit: number, seconds = 10) {
    try {
      const response = await fetch(origin + path, { signal: AbortSignal.timeout(seconds * 1000) });
      if (!response.ok) throw Error("Open VSX is not available right now.");
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of response.body ?? []) {
        size += chunk.byteLength;
        if (size > limit) throw Error("That theme extension is too large.");
        chunks.push(chunk);
      }
      return Buffer.concat(chunks);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      if (error.name === "TimeoutError") throw Error("Open VSX took too long to respond.");
      if ("code" in error) throw Error("Could not reach Open VSX.");
      throw error;
    }
  }
  const files = (publisher: string, name: string, version: string) =>
    `/api/${[publisher, name, version].map(encodeURIComponent).join("/")}/file/`;

  /** The search also finds icon themes. Only the manifest says what an extension brings. */
  async function extension(found: unknown): Promise<ThemeExtension[]> {
    if (!isRecord(found)) return [];
    const [publisher, name, version] = [found.namespace, found.name, found.version].map(text);
    if (!part.test(publisher) || !part.test(name) || !versionPattern.test(version)) return [];
    const manifest = parseJsonc(
      (await read(files(publisher, name, version) + "package.json", maxAnswer)).toString(),
    );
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
  }

  return {
    async search(query: string, sortBy: ThemeSort): Promise<ThemeExtension[]> {
      if (typeof query !== "string" || !query.trim() || query.length > 200)
        throw Error("Enter a shorter search.");
      if (!themeSorts.includes(sortBy)) throw Error("Unknown order");
      const asked = new URLSearchParams({
        query: query.trim(),
        category: "Themes",
        sortBy,
        sortOrder: "desc",
        size: "16",
      });
      const found = await read("/api/-/search?" + asked, maxAnswer);
      const answer: unknown = await new Response(found).json().catch(() => undefined);
      if (!isRecord(answer) || !Array.isArray(answer.extensions))
        throw Error("Open VSX is not available right now.");
      const results = await Promise.allSettled(answer.extensions.slice(0, 16).map(extension));
      const failed = results.find((result) => result.status === "rejected");
      if (failed && results.every((result) => result.status === "rejected")) throw failed.reason;
      return results.flatMap((result) => (result.status === "fulfilled" ? result.value : []));
    },
    /** Downloads an extension and returns its themes. */
    async themes(id: string, version: string): Promise<ImportedTheme[]> {
      const [publisher = "", name = "", ...rest] = String(id).split(".");
      if (!part.test(publisher) || !part.test(name) || rest.length || !versionPattern.test(version))
        throw Error("Unknown theme extension");
      const file = `${files(publisher, name, version)}${encodeURIComponent(`${id}-${version}`)}`;
      const [archive, checksum] = await Promise.all([
        read(file + ".vsix", maxPackage, 60),
        read(file + ".sha256", 256),
      ]);
      const expected = checksum.toString().trim().split(/\s/)[0].toLowerCase();
      if (new Bun.CryptoHasher("sha256").update(archive).digest("hex") !== expected)
        throw Error("That download is damaged. Try again.");
      let themes: ImportedTheme[];
      try {
        themes = parseVsix(archive);
      } catch {
        throw Error("That extension package could not be opened.");
      }
      if (!themes.length) throw Error("That extension has no color theme this app can read.");
      return themes;
    },
  };
}
