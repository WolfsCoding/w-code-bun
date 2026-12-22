import { readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const packages = [
  "vscode-html-languageservice",
  "vscode-css-languageservice",
  "vscode-json-languageservice",
  "vscode-languageserver-textdocument",
  "vscode-languageserver-types",
  "vscode-uri",
  "jsonc-parser",
  "@vscode/l10n",
];

// Bun macro. Like the TypeScript worker, the services stay out of main.js and load on first use.
export function packWebWorker() {
  const notices = packages.flatMap((name) => {
    const folder = dirname(Bun.resolveSync(name + "/package.json", import.meta.dir));
    return readdirSync(folder)
      .filter((file) => /^(license|thirdpartynotices)/i.test(file))
      .map((file) => name + "\n" + readFileSync(join(folder, file), "utf8"));
  });
  notices.push(
    "JSON schemas for package.json and tsconfig.json\n" +
      readFileSync(join(import.meta.dir, "../../../../licenses/schemastore.txt"), "utf8"),
  );
  // A macro cannot await the bundler, so run it apart.
  const worker = Bun.spawnSync([
    process.execPath,
    "build",
    join(import.meta.dir, "worker.ts"),
    "--target=browser",
    "--format=iife",
    "--minify",
  ]);
  if (worker.exitCode) throw Error("Language worker build failed: " + worker.stderr.toString());
  const source = "/* " + notices.join("\n").replaceAll("*/", "* /") + " */\n" + worker.stdout;
  const path = join(import.meta.dir, "..", "generated", "web-worker.gz");
  const temp = path + "." + crypto.randomUUID() + ".tmp";
  writeFileSync(temp, Bun.gzipSync(source, { level: 6 }));
  renameSync(temp, path);
}
