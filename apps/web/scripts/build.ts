import { cp } from "node:fs/promises";
import { join, resolve } from "node:path";

const app = resolve(import.meta.dir, "..");
const root = resolve(app, "../..");
const outdir = join(root, "dist");
const font = Bun.resolveSync(
  "@fontsource-variable/inter/files/inter-latin-wght-normal.woff2",
  import.meta.dir,
);
/** A page of its own next to the workbench, with nothing of the workbench in it. */
const page = (name: string, entry: string, files: string[]) => {
  const source = join(app, "src/pages", name);
  return [
    ...["index.html", name + ".css", ...files].map((file) =>
      cp(join(source, file), join(outdir, name, file)),
    ),
    Bun.build({
      entrypoints: [join(source, entry)],
      outdir: join(outdir, name),
      naming: name + ".js",
      format: "esm",
      target: "browser",
      define: { "process.env.NODE_ENV": JSON.stringify("production") },
      minify: true,
    }).then((result) => {
      if (!result.success) throw new AggregateError(result.logs, `The build of the ${name} page failed`);
    }),
  ];
};
await Promise.all([
  cp(join(app, "assets"), outdir, { recursive: true }),
  cp(font, join(outdir, "inter.woff2")),
  cp(join(root, "packages/devices/src/scrcpy/scrcpy-server"), join(outdir, "scrcpy-server")),
  cp(join(app, "src/style.css"), join(outdir, "style.css")),
  cp(join(app, "src/i18n/translations"), join(outdir, "i18n"), { recursive: true }),
  ...page("account", "main.ts", ["callback.js"]),
  ...page("guest", "main.tsx", []),
  ...page("pair", "main.ts", []),
  Bun.build({
    entrypoints: [join(app, "src/main.tsx")],
    outdir,
    format: "esm",
    target: "browser",
    define: {
      "process.env.NODE_ENV": JSON.stringify("production"),
      "process.env.WCB_APP_STORE_URL": JSON.stringify(process.env.WCB_APP_STORE_URL ?? ""),
      "process.env.WCB_GOOGLE_PLAY_URL": JSON.stringify(process.env.WCB_GOOGLE_PLAY_URL ?? ""),
    },
    minify: true,
    // Diagrams and math load with the first reply that has one.
    splitting: true,
    // The editor macros write these assets during this build. Bun's directory cache can
    // predate the first write, so give the file loader the paths directly.
    plugins: [
      {
        name: "editor-workers",
        setup(build) {
          build.onResolve(
            { filter: /^\.\.\/generated\/(typescript|web)-worker\.gz$/ },
            ({ path, resolveDir }) => ({
              path: resolve(resolveDir, path),
            }),
          );
        },
      },
    ],
  }).then((result) => {
    if (!result.success) throw new AggregateError(result.logs, "Workbench build failed");
  }),
]);
// A custom frontend window reloads on a new index.html, so it lands last. A copy would keep
// the source's modification time and look unchanged.
await Bun.write(join(outdir, "index.html"), await Bun.file(join(app, "src/index.html")).text());
