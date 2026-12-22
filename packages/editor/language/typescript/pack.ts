import { readdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { join, dirname } from "node:path";

// Bun macro. Keep the existing single-entry web build: the file loader fingerprints
// the generated asset, and neither compiler nor declaration text enters main.js.
export function packLanguageWorker() {
  const compiler = Bun.resolveSync("typescript", import.meta.dir);
  const lib = dirname(compiler);
  const read = (file: string) => readFileSync(file, "utf8");
  // A project's tsconfig may name any of the standard libraries.
  const declarations = Object.fromEntries(
    readdirSync(lib)
      .filter((file) => /^lib\..*\.d\.ts$/.test(file))
      .map((file) => [file, read(join(lib, file))]),
  );
  const notices = ["LICENSE.txt", "ThirdPartyNoticeText.txt"]
    .map((file) => read(join(lib, "..", file)))
    .join("\n");
  // The worker spans several modules. A macro cannot await the bundler, so run it apart.
  const worker = Bun.spawnSync([
    process.execPath,
    "build",
    join(import.meta.dir, "worker.ts"),
    "--target=browser",
    "--format=iife",
  ]);
  if (worker.exitCode) throw Error("Language worker build failed: " + worker.stderr.toString());
  const source = [
    "/* " + notices.replaceAll("*/", "* /") + " */",
    read(compiler).replace(/^\/\/# sourceMappingURL=.*$/m, ""),
    "const standardLibraries = " + JSON.stringify(declarations) + ";",
    worker.stdout.toString(),
  ].join("\n");
  const path = join(import.meta.dir, "..", "generated", "typescript-worker.gz");
  const temp = path + "." + crypto.randomUUID() + ".tmp";
  writeFileSync(temp, Bun.gzipSync(source, { level: 6 }));
  renameSync(temp, path);
}
