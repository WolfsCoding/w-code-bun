import { statSync, watch } from "node:fs";
import { cp, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
const outdir = "dist";
const watching = process.argv.includes("--watch");
let started = 0;
async function build() {
  started = Date.now();
  // A window can be showing the folder, so a rebuild replaces files and a failed one leaves them.
  if (!watching) await rm(outdir, { recursive: true, force: true });
  await mkdir(outdir, { recursive: true });
  await Promise.all([
    cp("assets", outdir, { recursive: true }),
    cp(
      "node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2",
      "dist/inter.woff2",
    ),
    cp("packages/devices/scrcpy/scrcpy-server", "dist/scrcpy-server"),
    cp("apps/workbench/style.css", "dist/style.css"),
    cp("apps/workbench/i18n/translations", "dist/i18n", { recursive: true }),
    cp("apps/account/index.html", "dist/account/index.html"),
    cp("apps/account/account.css", "dist/account/account.css"),
    cp("apps/account/callback.js", "dist/account/callback.js"),
    cp("apps/pair/index.html", "dist/pair/index.html"),
    cp("apps/pair/pair.css", "dist/pair/pair.css"),
    Bun.build({
      entrypoints: ["apps/pair/main.ts"],
      outdir: "dist/pair",
      naming: "pair.js",
      target: "browser",
      minify: true,
    }).then((result) => {
      if (!result.success) throw new AggregateError(result.logs, "Pairing page build failed");
    }),
    cp("apps/guest/index.html", "dist/guest/index.html"),
    cp("apps/guest/guest.css", "dist/guest/guest.css"),
    Bun.build({
      entrypoints: ["apps/guest/main.tsx"],
      outdir: "dist/guest",
      naming: "guest.js",
      target: "browser",
      define: { "process.env.NODE_ENV": JSON.stringify("production") },
      minify: true,
    }).then((result) => {
      if (!result.success) throw new AggregateError(result.logs, "Guest page build failed");
    }),
    // The `w-code` command. It serves the folder it is in, so SSH and WSL can copy both at once.
    Bun.build({
      entrypoints: ["apps/cli/main.ts"],
      outdir: "dist/cli",
      target: "bun",
      minify: true,
    }).then((result) => {
      if (!result.success) throw new AggregateError(result.logs, "Command build failed");
    }),
    Bun.build({
      entrypoints: ["apps/account/main.ts"],
      outdir: "dist/account",
      naming: "account.js",
      format: "esm",
      target: "browser",
      define: { "process.env.NODE_ENV": JSON.stringify("production") },
      minify: true,
    }).then((result) => {
      if (!result.success) throw new AggregateError(result.logs, "Account page build failed");
    }),
    Bun.build({
      entrypoints: ["apps/workbench/main.tsx"],
      outdir,
      format: "esm",
      target: "browser",
      define: { "process.env.NODE_ENV": JSON.stringify("production") },
      minify: true,
      // Diagrams and math load with the first reply that has one.
      splitting: true,
    }).then((result) => {
      if (!result.success) throw new AggregateError(result.logs, "Workbench build failed");
    }),
  ]);
  // A custom frontend window reloads on a new index.html, so it lands last. A copy would keep
  // the source's modification time and look unchanged.
  await Bun.write("dist/index.html", await Bun.file("apps/workbench/index.html").text());
}

if (!watching) await build();
else {
  const rebuild = () =>
    build().then(
      () => console.log(`Built ${outdir} in ${Date.now() - started} ms`),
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
  for (const directory of ["apps", "packages", "assets"])
    watch(directory, { recursive: true }, (_, name) => {
      const path = join(directory, String(name));
      // The build writes the packed language workers there.
      if (/[\\/]generated([\\/]|$)/.test(path) || !changed(path)) return;
      clearTimeout(timer);
      timer = setTimeout(() => (queue = queue.then(rebuild)), 100);
    });
}
