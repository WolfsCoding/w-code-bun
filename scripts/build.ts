import { buildEditor } from "../packages/editor/build";
import { cp, mkdir, rm } from "node:fs/promises";
const outdir = "dist";
await rm(outdir, { recursive: true, force: true });
await mkdir(outdir, { recursive: true });
await Promise.all([
  cp("assets", outdir, { recursive: true }),
  cp("node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2", "dist/inter.woff2"),
  cp("apps/workbench/index.html", "dist/index.html"),
  cp("apps/workbench/style.css", "dist/style.css"),
  buildEditor(outdir),
  Bun.build({
    entrypoints: ["apps/workbench/main.tsx"],
    outdir,
    format: "esm",
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    minify: true,
  }).then((result) => {
    if (!result.success) throw new AggregateError(result.logs, "Workbench build failed");
  }),
]);
