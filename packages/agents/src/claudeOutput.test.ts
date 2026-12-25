import { afterAll, expect, test } from "bun:test";
import { appendFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clip } from "./activity";
import { followOutput, printedBy } from "./claudeOutput";

const root = await mkdtemp(join(tmpdir(), "wcb-output-"));
afterAll(() => rm(root, { recursive: true, force: true }));

test("follows what a running command prints, also when its file comes late", async () => {
  const seen = { text: "", wake: () => {} };
  const until = (text: string) =>
    new Promise<void>((resolve) => {
      seen.wake = () => seen.text === text && resolve();
      seen.wake();
    });
  const stop = new AbortController();
  const following = followOutput(
    { root, session: "s", task: "t" },
    (text) => {
      seen.text += text;
      seen.wake();
    },
    stop.signal,
  );
  const folder = join(root, "project", "s", "tasks");
  await mkdir(folder, { recursive: true });
  await mkdir(join(root, "another"));
  const file = join(folder, "t.output");
  const bytes = Buffer.from("one\nzwölf\n");
  // Cuts the ö in two.
  await appendFile(file, bytes.subarray(0, 7));
  await until("one\nzw");
  await appendFile(file, bytes.subarray(7));
  await until("one\nzwölf\n");
  stop.abort();
  await following;
});

test("a finished command shows its start and its end where Claude's text has neither", async () => {
  const file = join(root, "long.txt");
  const all = Array.from({ length: 9000 }, (_, i) => "line " + i).join("\n");
  await Bun.write(file, all);
  const printed = printedBy({ stdout: all.slice(0, 30000), stderr: "", persistedOutputPath: file })!;
  expect(clip(printed)).toStartWith("line 0\n");
  expect(printed).toEndWith("line 8999");
  expect(printedBy({ stdout: "out", stderr: "err" })).toBe("out\nerr");
  expect(printedBy({ stdout: "out", persistedOutputPath: join(root, "gone") })).toBe("out");
  expect(printedBy("Error: Exit code 3")).toBeUndefined();
  expect(printedBy(undefined)).toBeUndefined();
});
