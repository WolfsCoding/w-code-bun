import { mkdirSync, readdirSync, readFileSync, rmSync, watch } from "node:fs";
import { join } from "node:path";

/**
 * The prompt links callback.js leaves in the profile, one file each. The workbench reads them, and
 * until it asks they wait, also over a start of the app. `arrived` runs for those that come later.
 */
export function promptLinks(profile: string, arrived: () => void) {
  const folder = join(profile, "links");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const links: string[] = [];
  function collect() {
    const files = readdirSync(folder).filter((name) => name.endsWith(".link"));
    for (const name of files) {
      links.push(readFileSync(join(folder, name), "utf8"));
      rmSync(join(folder, name));
    }
    return files.length > 0;
  }
  collect();
  const watcher = watch(folder, () => {
    if (collect()) arrived();
  });
  return { take: () => links.splice(0), close: () => watcher.close() };
}
