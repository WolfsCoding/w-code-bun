// Builds dist/: the workbench, the pages next to it and the `w-code` command that serves them. Each
// app has its own build script. The desktop app, SSH and WSL copy the folder as a whole.
import { statSync, watch } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const outdir = join(root, "dist");
const watching = process.argv.includes("--watch");
let started = 0;
async function buildApp(app: string) {
  const child = Bun.spawn([process.execPath, join(root, "apps", app, "scripts/build.ts")], {
    stdout: "inherit",
    stderr: "inherit",
  });
  if (await child.exited) throw Error(`The build of apps/${app} failed`);
}
async function build() {
  started = Date.now();
  // A window can be showing the folder, so a rebuild replaces files and a failed one leaves them.
  if (!watching) await rm(outdir, { recursive: true, force: true });
  await mkdir(outdir, { recursive: true });
  await Promise.all(["account", "cli", "guest", "pair"].map(buildApp));
  // It writes the index.html that windows watch, so everything else has to be there.
  await buildApp("workbench");
}

if (!watching)
  await build().catch((error: Error) => {
    console.error(error.message);
    process.exit(1);
  });
else {
  const rebuild = () =>
    build().then(
      () => console.log(`Built dist in ${Date.now() - started} ms`),
      (error) => console.error(error),
    );
  let queue = rebuild();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Windows reports reads as changes, and the build itself reads every source.
  const changed = (path: string) => {
    try {
      return statSync(path).mtimeMs > started;
    } catch {
      return true;
    }
  };
  for (const directory of ["apps", "packages"])
    watch(join(root, directory), { recursive: true }, (_, name) => {
      const path = join(root, directory, String(name));
      // Only sources and assets go into dist, and the build writes the packed language workers.
      if (!/[\\/](src|assets)[\\/]/.test(path)) return;
      if (/[\\/](generated|node_modules)([\\/]|$)/.test(path) || !changed(path)) return;
      clearTimeout(timer);
      timer = setTimeout(() => (queue = queue.then(rebuild)), 100);
    });
}
