import { readFileSync, writeFileSync, renameSync } from "node:fs";
import { join, dirname } from "node:path";

// Bun macro. Keep the existing single-entry web build: the file loader fingerprints
// the generated asset, and neither compiler nor declaration text enters main.js.
export function packLanguageWorker() {
  const compiler = Bun.resolveSync("typescript", import.meta.dir);
  const lib = dirname(compiler);
  const read = (file: string) => readFileSync(file, "utf8");
  const declarations: Record<string, string> = {};
  function include(name: string) {
    const file = "lib." + name + ".d.ts";
    if (Object.hasOwn(declarations, file)) return;
    const source = read(join(lib, file));
    declarations[file] = source;
    for (const match of source.matchAll(/^\/\/\/ <reference lib="([\w.]+)"/gm)) include(match[1]);
  }
  include("es2024.full");
  const notices = ["LICENSE.txt", "ThirdPartyNoticeText.txt"]
    .map((file) => read(join(lib, "..", file)))
    .join("\n");
  const worker = new Bun.Transpiler({ loader: "ts", target: "browser" }).transformSync(
    read(join(import.meta.dir, "worker.ts")),
  );
  const source = [
    "/* " + notices.replaceAll("*/", "* /") + " */",
    read(compiler).replace(/^\/\/# sourceMappingURL=.*$/m, ""),
    "const standardLibraries = " + JSON.stringify(declarations) + ";",
    worker,
  ].join("\n");
  const path = join(import.meta.dir, "generated", "typescript-worker.gz");
  const temp = path + "." + crypto.randomUUID() + ".tmp";
  writeFileSync(temp, Bun.gzipSync(source, { level: 6 }));
  renameSync(temp, path);
}
