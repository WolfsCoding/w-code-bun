const workers = [
  "monaco-editor/esm/vs/editor/editor.worker.js",
  "monaco-editor/esm/vs/language/typescript/ts.worker.js",
  "monaco-editor/esm/vs/language/json/json.worker.js",
  "monaco-editor/esm/vs/language/css/css.worker.js",
  "monaco-editor/esm/vs/language/html/html.worker.js",
];

/** Emits editor.worker.js, ts.worker.js, json.worker.js, css.worker.js and html.worker.js into outdir. */
export async function buildEditor(outdir: string) {
  const result = await Bun.build({
    entrypoints: workers.map((path) => Bun.resolveSync(path, import.meta.dir)),
    outdir,
    target: "browser",
    format: "iife",
    naming: "[name].[ext]",
    minify: true,
  });
  if (!result.success) throw new AggregateError(result.logs, "Monaco worker build failed");
}
