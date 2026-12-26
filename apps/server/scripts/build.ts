import { resolve } from "node:path";

// The `w-code` command. It serves the folder it is in, so SSH and WSL can copy both at once.
const result = await Bun.build({
  entrypoints: [resolve(import.meta.dir, "../src/cli/main.ts")],
  outdir: resolve(import.meta.dir, "../../../dist/cli"),
  target: "bun",
  minify: true,
});
if (!result.success) throw new AggregateError(result.logs, "Command build failed");
