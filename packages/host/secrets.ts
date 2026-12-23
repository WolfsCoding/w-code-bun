import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const LIFETIME = 24 * 60 * 60 * 1000;

/**
 * The secrets the user attached to messages, one private file each, so an agent's commands can
 * read a value that no message or saved thread holds. A file lasts 24 hours, as in T3 Code.
 */
export function secretFiles(dir: string) {
  function sweep() {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return; // Nothing was saved in this profile yet.
    }
    for (const name of names) {
      if (!/^[0-9a-f]{32}$/.test(name)) continue;
      const path = join(dir, name);
      try {
        if (Date.now() - statSync(path).mtimeMs >= LIFETIME) rmSync(path);
      } catch {
        // Another window deleted it, or a command still reads it. The next sweep gets it.
      }
    }
  }
  sweep();
  const timer = setInterval(sweep, 10 * 60 * 1000);
  timer.unref();
  return {
    /** Returns the path of the file. */
    save(value: unknown) {
      if (typeof value !== "string" || !value.trim() || value.length > 65536)
        throw Error("Enter a secret of up to 64 KB.");
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const path = join(dir, crypto.randomUUID().replaceAll("-", ""));
      writeFileSync(path, value.trim(), { mode: 0o600, flag: "wx" });
      return path;
    },
    close: () => clearInterval(timer),
  };
}
