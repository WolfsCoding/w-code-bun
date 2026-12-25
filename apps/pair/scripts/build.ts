import { cp } from "node:fs/promises";
import { join, resolve } from "node:path";

const source = resolve(import.meta.dir, "../src");
const outdir = resolve(import.meta.dir, "../../../dist/pair");
await Promise.all([
  ...["index.html", "pair.css"].map((name) => cp(join(source, name), join(outdir, name))),
  Bun.build({
    entrypoints: [join(source, "main.ts")],
    outdir,
    naming: "pair.js",
    target: "browser",
    minify: true,
  }).then((result) => {
    if (!result.success) throw new AggregateError(result.logs, "Pairing page build failed");
  }),
]);
