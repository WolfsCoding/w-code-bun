import { cp } from "node:fs/promises";
import { join, resolve } from "node:path";

const source = resolve(import.meta.dir, "../src");
const outdir = resolve(import.meta.dir, "../../../dist/account");
await Promise.all([
  ...["index.html", "account.css", "callback.js"].map((name) =>
    cp(join(source, name), join(outdir, name)),
  ),
  Bun.build({
    entrypoints: [join(source, "main.ts")],
    outdir,
    naming: "account.js",
    format: "esm",
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    minify: true,
  }).then((result) => {
    if (!result.success) throw new AggregateError(result.logs, "Account page build failed");
  }),
]);
