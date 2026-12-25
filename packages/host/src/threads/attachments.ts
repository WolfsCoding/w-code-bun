import { mkdirSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { appendFile, mkdir, stat } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { attachLimits } from "@w-code/protocol/attachments";

const UNUSED = 24 * 60 * 60 * 1000;
const uuid = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const isUpload = RegExp(`^${uuid}$`);

/** A name every file system takes, with the extension kept so an agent knows what it opens. */
export function fileName(name: string) {
  const base = name
    .split(/[\\/]/)
    .pop()!
    .replace(/[<>:"|?*\u0000-\u001f\u007f]/g, "_")
    .replace(/[. ]+$/, "");
  const extension = /\.[^.]{1,12}$/.exec(base)?.[0] ?? "";
  const short = base.slice(0, base.length - extension.length).slice(0, 80) + extension;
  return /^(con|prn|aux|nul|com\d|lpt\d)?(\.|$)/i.test(short) ? "_" + short : short;
}

/**
 * The host's copies of attached files, as `<upload>/<name>`. `saved` returns every text that can
 * still name one.
 */
export function attachmentFiles(dir: string, saved: () => string[]) {
  /** Deletes copies older than a day that no saved draft, queue, message or stash names. */
  function sweep(now = Date.now()) {
    let uploads: string[];
    try {
      uploads = readdirSync(dir);
    } catch {
      return; // Nothing was attached in this profile yet.
    }
    const old = uploads.filter(
      (name) => isUpload.test(name) && now - statSync(join(dir, name)).mtimeMs >= UNUSED,
    );
    if (!old.length) return;
    const named = new Set(
      saved().flatMap((text) => Array.from(text.matchAll(RegExp(uuid, "g")), ([id]) => id)),
    );
    for (const upload of old) {
      if (named.has(upload)) continue;
      try {
        rmSync(join(dir, upload), { recursive: true });
      } catch {
        // An agent's command still reads it. The next start gets it.
      }
    }
  }
  const timer = setTimeout(() => {
    try {
      sweep();
    } catch (error) {
      console.error("Could not clean up attachments.", error);
    }
  }, 5000);
  timer.unref();
  const holds = (folder: string) =>
    dirname(resolve(folder)) === resolve(dir) && isUpload.test(basename(folder));
  return {
    sweep,
    /** Appends one part of an upload, which starts at offset 0. Returns the path of the copy. */
    async write(query: URLSearchParams, part: ArrayBuffer) {
      const upload = query.get("upload") ?? "";
      const offset = Number(query.get("offset"));
      if (!isUpload.test(upload) || !Number.isSafeInteger(offset) || offset < 0)
        throw Error("Invalid attachment");
      if (offset + part.byteLength > attachLimits.file) throw Error("Attach files up to 2 GB each.");
      const path = join(dir, upload, fileName(query.get("name") ?? ""));
      if (!offset) await mkdir(join(dir, upload), { recursive: true, mode: 0o700 });
      else if ((await stat(path)).size !== offset)
        throw Error("The upload was interrupted. Attach the file again.");
      await appendFile(path, new Uint8Array(part), { mode: 0o600, flag: offset ? "a" : "wx" });
      return path;
    },
    /** Whether a folder is the one of a single upload. */
    holds,
    /** The full path of a copy. Anything else on the disk is refused, also through a link. */
    find(path: unknown) {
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
    },
    /** The folder Claude's file tools may use in every turn, so a steer can bring a file too. */
    folder() {
      // cmd.exe would act on these characters if Claude is installed as a shim.
      if (/[&|<>^%!"]/.test(dir)) return [];
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      return [dir];
    },
    /** A turn may only send images that were pasted into it or copied here. */
    check(images: unknown) {
      if (!Array.isArray(images)) return;
      const root = resolve(dir) + sep;
      for (const image of images)
        if (typeof image !== "string" || !(image.startsWith("data:") || resolve(image).startsWith(root)))
          throw Error("Invalid image attachment");
    },
    close: () => clearTimeout(timer),
  };
}
