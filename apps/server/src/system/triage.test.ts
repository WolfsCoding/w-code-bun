import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isTriage, triagePrompt } from "@w-code/contracts/triage";
import { git } from "@w-code/workspace/git";
import { prepareTriage } from "./triage";

let profile = "";
beforeEach(async () => void (profile = await mkdtemp(join(tmpdir(), "wcb-triage-"))));
afterEach(() => rm(profile, { recursive: true, force: true }));
const prepare = (repository: string) =>
  prepareTriage({ database: join(profile, "own.sqlite"), host: "runs", inside: true, repository });

test("an agent gets the facts, the playbook and the source", async () => {
  const repository = join(profile, "repository");
  await Bun.write(join(repository, "README.md"), "hello");
  await git(repository, ["init", "--quiet"]);
  await git(repository, ["add", "."]);
  await git(repository, ["-c", "user.name=a", "-c", "user.email=a@b.invalid", "commit", "-qm", "a"]);
  const { file, folder, source } = await prepare(repository);
  const text = await Bun.file(file).text();
  for (const part of [
    join(profile, "own.sqlite"),
    join(profile, "logs", "own.jsonl"),
    join(folder, "source"),
    "You are a thread of the W Code described here.",
    "# W Code triage playbook",
  ])
    expect(text).toContain(part);
  await source;
  expect(await Bun.file(join(folder, "source/README.md")).text()).toBe("hello");
});

test("it goes on without the source, and leaves nothing half done", async () => {
  const { folder, source } = await prepare(join(profile, "nowhere"));
  await source;
  expect(await readdir(folder)).toEqual(["prompt.md"]);
});

test("only a draft that still points at the playbook is a triage draft", () => {
  const draft = triagePrompt("C:\\Users\\a b\\.w-code-bun\\triage\\2026\\prompt.md");
  expect(isTriage(draft + "Files do not load")).toBeTrue();
  expect(isTriage(triagePrompt("/home/a/.w-code-bun/triage/2026/prompt.md"))).toBeTrue();
  expect(isTriage("Please " + draft)).toBeFalse();
  expect(isTriage("Read `docs/triage.md` and follow it.")).toBeFalse();
});
