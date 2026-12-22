import { cp, mkdir, rm } from "node:fs/promises";
const outdir = "dist";
await rm(outdir, { recursive: true, force: true });
await mkdir(outdir, { recursive: true });
await Promise.all([
  cp("assets", outdir, { recursive: true }),
  cp("node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2", "dist/inter.woff2"),
  cp("apps/workbench/index.html", "dist/index.html"),
  cp("apps/workbench/style.css", "dist/style.css"),
  cp("apps/account/index.html", "dist/account/index.html"),
  cp("apps/account/account.css", "dist/account/account.css"),
  cp("apps/account/callback.js", "dist/account/callback.js"),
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
  }).then((result) => {
    if (!result.success) throw new AggregateError(result.logs, "Workbench build failed");
  }),
]);
