import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as Schema from "effect/Schema";

const decodeArgs = Schema.decodeUnknownSync(Schema.mutable(Schema.Array(Schema.String)));

/** A stand-in for the 1Password CLI that knows only `items` and notes how it was called. */
export async function fakeOp(dir: string, items: Record<string, string>) {
  const script = join(dir, "op.ts");
  const log = join(dir, "op.log");
  await Bun.write(
    script,
    `import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");
const items = ${JSON.stringify(items)};
const path = args.at(-1);
if (!(path in items)) {
  const [vault, item] = path.slice(5).split("/");
  console.error(\`[ERROR] 2026/12/23 10:00:00 "\${item}" isn't an item in the "\${vault}" vault.\`);
  process.exit(1);
}
process.stdout.write(items[path]);
`,
  );
  return {
    command: [process.execPath, script],
    calls: (): string[][] =>
      existsSync(log)
        ? readFileSync(log, "utf8")
            .trim()
            .split("\n")
            .map((line) => decodeArgs(JSON.parse(line)))
        : [],
  };
}
