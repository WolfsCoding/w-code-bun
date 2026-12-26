import { Context, Effect, Exit, Layer, Scope, Semaphore } from "effect";
import {
  asyncMethod,
  persist,
  persistAsync,
  PersistenceError,
  syncMethod,
  syncResult,
} from "./persistence";
import { mkdirSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { appendFile, mkdir, stat } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { attachLimits, fileName } from "@w-code/contracts/attachments";

const UNUSED = 24 * 60 * 60 * 1000;
const uuid = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const isUpload = RegExp(`^${uuid}$`);

/**
 * The host's copies of attached files, as `<upload>/<name>`. `saved` returns every text that can
 * still name one.
 */
export const makeAttachmentFiles = Effect.fn("AttachmentFiles.make")(function* (
  dir: string,
  saved: () => string[],
) {
  /** Deletes copies older than a day that no saved draft, queue, message or stash names. */
  const sweep = Effect.fn("AttachmentFiles.sweep")(function* (now = Date.now()) {
    const uploads = yield* persist("attachments.list", () => readdirSync(dir)).pipe(
      Effect.orElseSucceed(() => []),
    );
    const old = yield* persist("attachments.stat", () =>
      uploads.filter((name) => isUpload.test(name) && now - statSync(join(dir, name)).mtimeMs >= UNUSED),
    );
    if (!old.length) return;
    const texts = yield* persist("attachments.references", saved);
    const named = new Set(
      texts.flatMap((text) => Array.from(text.matchAll(RegExp(uuid, "g")), ([id]) => id)),
    );
    for (const upload of old) {
      // An agent may still have the file open. The next start retries cleanup.
      if (!named.has(upload))
        yield* Effect.ignore(
          persist("attachments.remove", () => rmSync(join(dir, upload), { recursive: true })),
        );
    }
  });
  const timer = setTimeout(() => {
    Effect.runSync(
      Effect.catch(sweep(), (error) =>
        Effect.sync(() => console.error("Could not clean up attachments.", error.cause)),
      ),
    );
  }, 5000);
  timer.unref();
  yield* Effect.addFinalizer(() => Effect.sync(() => clearTimeout(timer)));
  const holds = (folder: string) =>
    dirname(resolve(folder)) === resolve(dir) && isUpload.test(basename(folder));
  // Count waiters as well as writers so a retry never races a newly-created semaphore.
  const writing = new Map<string, { lock: Semaphore.Semaphore; users: number }>();
  const withUpload = <A, E>(upload: string, write: Effect.Effect<A, E>) =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const entry = writing.get(upload) ?? { lock: Semaphore.makeUnsafe(1), users: 0 };
        entry.users++;
        writing.set(upload, entry);
        return entry;
      }),
      ({ lock }) => lock.withPermit(write),
      (entry) =>
        Effect.sync(() => {
          if (--entry.users === 0) writing.delete(upload);
        }),
    );
  return {
    sweep,
    /** Appends one part of an upload, which starts at offset 0. Returns the path of the copy. */
    write: Effect.fn("AttachmentFiles.write")(function* (query: URLSearchParams, part: ArrayBuffer) {
      const { upload, offset, path } = yield* persist("attachments.validate", () => {
        const upload = query.get("upload") ?? "";
        const offset = Number(query.get("offset"));
        if (!isUpload.test(upload) || !Number.isSafeInteger(offset) || offset < 0)
          throw Error("Invalid attachment");
        if (offset + part.byteLength > attachLimits.file) throw Error("Attach files up to 2 GB each.");
        const path = join(dir, upload, fileName(query.get("name") ?? ""));
        return { upload, offset, path };
      });
      return yield* withUpload(
        upload,
        Effect.gen(function* () {
          if (!offset)
            yield* persistAsync("attachments.mkdir", () =>
              mkdir(join(dir, upload), { recursive: true, mode: 0o700 }),
            );
          else if ((yield* persistAsync("attachments.stat", () => stat(path))).size !== offset)
            return yield* Effect.fail(
              new PersistenceError({
                operation: "attachments.offset",
                cause: Error("The upload was interrupted. Attach the file again."),
              }),
            );
          // appendFile cannot be cancelled. Keep the permit until the write really settles.
          yield* Effect.uninterruptible(
            persistAsync("attachments.append", () =>
              appendFile(path, new Uint8Array(part), { mode: 0o600, flag: offset ? "a" : "wx" }),
            ),
          );
          return path;
        }),
      );
    }),
    /** Whether a folder is the one of a single upload. */
    holds,
    /** The full path of a copy. Anything else on the disk is refused, also through a link. */
    find: (path: unknown) =>
      persist("attachments.find", () => {
        if (typeof path !== "string" || !holds(dirname(path))) throw Error("Invalid attachment");
        let file: string;
        try {
          file = realpathSync(path);
        } catch {
          throw Error("This file is gone. Its copy was deleted.");
        }
        if (dirname(dirname(file)) !== realpathSync(dir) || !statSync(file).isFile())
          throw Error("Invalid attachment");
        return resolve(path);
      }),
    /** The folder Claude's file tools may use in every turn, so a steer can bring a file too. */
    folder: () =>
      persist("attachments.folder", () => {
        // cmd.exe would act on these characters if Claude is installed as a shim.
        if (/[&|<>^%!"]/.test(dir)) return [];
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        return [dir];
      }),
    /** A turn may only send images that were pasted into it or copied here. */
    check: (images: unknown) =>
      persist("attachments.check", () => {
        if (!Array.isArray(images)) return;
        const root = resolve(dir) + sep;
        for (const image of images)
          if (
            typeof image !== "string" ||
            !(image.startsWith("data:") || resolve(image).startsWith(root))
          )
            throw Error("Invalid image attachment");
      }),
  };
});

export class AttachmentFiles extends Context.Service<
  AttachmentFiles,
  Effect.Success<ReturnType<typeof makeAttachmentFiles>>
>()("w-code/AttachmentFiles") {
  static layer = (dir: string, saved: () => string[]) =>
    Layer.effect(AttachmentFiles, makeAttachmentFiles(dir, saved));
}

export function attachmentFiles(dir: string, saved: () => string[]) {
  const scope = Scope.makeUnsafe();
  const files = syncResult(makeAttachmentFiles(dir, saved).pipe(Scope.provide(scope)));
  return {
    sweep: syncMethod(files.sweep),
    write: asyncMethod(files.write),
    holds: files.holds,
    find: syncMethod(files.find),
    folder: syncMethod(files.folder),
    check: syncMethod(files.check),
    close: () => Effect.runSync(Scope.close(scope, Exit.void)),
  };
}
