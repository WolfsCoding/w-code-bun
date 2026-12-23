import { readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assetPath } from "../../packages/host";

/** The real path of a build folder. Throws when it holds no index.html. */
export function buildFolder(path: string) {
  try {
    const directory = realpathSync(path);
    assetPath(directory, "index.html");
    return directory;
  } catch {
    throw Error("Choose a build folder that contains index.html.");
  }
}

// Adapted from DesktopCustomFrontend in T3 Code. The choice is kept outside the database, so
// deleting one file brings the bundled workbench back.
export function customFrontend(profile: string) {
  const file = join(profile, "custom-frontend.json");
  let saved: string | undefined;
  let current: string | undefined;
  try {
    const { directory } = JSON.parse(readFileSync(file, "utf8"));
    if (typeof directory === "string") {
      saved = directory;
      // The path must still lead to the folder the user trusted.
      if (buildFolder(directory) === directory) current = directory;
    }
  } catch {}
  return {
    /** The remembered folder. The bundled workbench stands in while it is unavailable. */
    get saved() {
      return saved;
    },
    /** The folder the main window shows, if not the bundled workbench. */
    get current() {
      return current;
    },
    use(directory: string) {
      writeFileSync(file, JSON.stringify({ directory }));
      saved = current = directory;
    },
    restore() {
      saved = current = undefined;
      rmSync(file, { force: true });
    },
  };
}
