import { afterEach, beforeEach, expect, test } from "bun:test";
import { readdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import type { SkillDraft } from "@w-code/contracts/skill";
import { agentConfigs } from "./agentConfigs";
import { parseSkill, skillPublicError, skillStore } from "./skills";

let home: string;
let store: ReturnType<typeof skillStore>;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "wcb-skills-"));
  store = skillStore(join(home, "own"), agentConfigs({}, home));
});
afterEach(() => rm(home, { recursive: true, force: true }));
const write = (path: string, text: string) => Bun.write(join(home, path), text);
const read = (path: string) => Bun.file(join(home, path)).text();
const ship: SkillDraft = {
  name: "ship",
  description: "Use when: I say ship",
  automatic: true,
  body: "# Steps\n\n1. Push\n",
  written: [],
  removed: [],
};
const text = (path: string, content: string) => ({ path, content, encoding: "utf8" as const });

test("skill effects are lazy and report validation failures before renaming", async () => {
  const create = store.save.effect(ship);
  expect(await store.list()).toEqual([]);
  const result = await Effect.runPromise(
    Effect.gen(function* () {
      yield* create;
      const invalid = { ...ship, name: "changed", written: [text("../bad", "x")] };
      return yield* store.save
        .effect(invalid, "ship")
        .pipe(Effect.catchTags({ SkillProblem: (error) => Effect.succeed(error.field) }));
    }),
  );
  expect(result).toBe("path");
  expect(await readdir(join(home, "own/skills"))).toEqual(["ship"]);
});

test("saves, renames and removes a skill, and keeps what else it holds", async () => {
  expect(await store.save(ship)).toEqual([
    { name: "ship", description: ship.description, automatic: true },
  ]);
  await write("own/skills/ship/scripts/run.sh", "echo");
  await write(
    "own/skills/ship/SKILL.md",
    (await read("own/skills/ship/SKILL.md")).replace("---\n", "---\nallowed-tools: Read\n"),
  );
  await store.save({ ...ship, name: "send", body: "Changed" }, "ship");
  expect(await store.read("send")).toEqual({
    name: "send",
    description: ship.description,
    automatic: true,
    body: "Changed\n",
    files: [{ path: "scripts/run.sh", text: "echo" }],
  });
  expect(parseSkill(await read("own/skills/send/SKILL.md")).header).toEqual({
    "allowed-tools": "Read",
    name: "send",
    description: ship.description,
  });
  expect(await store.remove("send")).toEqual([]);
  expect(await readdir(join(home, "own/skills"))).toEqual([]);
});

test("writes and removes the files of a skill, and leaves the others", async () => {
  const image = Buffer.from([0, 255, 1]);
  const files = [
    text("scripts/run.sh", "#!/bin/sh\n"),
    { path: "logo.png", content: image.toString("base64"), encoding: "base64" as const },
  ];
  await store.save({ ...ship, written: files });
  expect((await store.read("ship")).files).toEqual([
    { path: "logo.png", text: undefined },
    { path: "scripts/run.sh", text: "#!/bin/sh\n" },
  ]);
  expect(await Bun.file(join(home, "own/skills/ship/logo.png")).bytes()).toEqual(new Uint8Array(image));

  // A name can go from a folder to a file. What came in from elsewhere since then stays.
  await write("own/skills/ship/later.md", "New");
  const change = { written: [text("scripts", "x")], removed: ["scripts/run.sh", "SKILL.md", "../ship"] };
  await store.save({ ...ship, ...change }, "ship");
  expect((await store.read("ship")).files.map(({ path }) => path)).toEqual([
    "later.md",
    "logo.png",
    "scripts",
  ]);
  const bad = [
    "../out.sh",
    "/out.sh",
    "C:/out.sh",
    "a\\b",
    "a//b",
    "a/.",
    "nul.txt",
    "a.",
    "",
    "LATER.md",
  ];
  for (const path of [...bad, "later.md/a", "skill.md", "agents/openai.yaml"])
    await expect(store.save({ ...ship, written: [text(path, "x")] }, "ship")).rejects.toThrow();
  await expect(
    store.save({ ...ship, written: [text("a", "x"), text("A", "x")] }, "ship"),
  ).rejects.toThrow("already a file");
  expect(await readdir(home)).toEqual(["own"]);
});

test("marks a skill for both agents as one that only its command starts", async () => {
  const codex = "own/skills/ship/agents/openai.yaml";
  const manual = { ...ship, automatic: false };
  expect(await store.save(manual)).toMatchObject([{ automatic: false }]);
  const { header } = parseSkill(await read("own/skills/ship/SKILL.md"));
  expect(header["disable-model-invocation"]).toBe(true);
  expect(Bun.YAML.parse(await read(codex))).toEqual({ policy: { allow_implicit_invocation: false } });
  expect((await store.read("ship")).files).toEqual([]);

  await store.save(ship, "ship");
  expect((await store.read("ship")).automatic).toBe(true);
  expect(await readdir(join(home, "own/skills/ship"))).toEqual(["SKILL.md"]);
  expect(await read("own/skills/ship/SKILL.md")).not.toContain("disable-model-invocation");

  // What else Codex is told stays.
  await write(codex, "interface:\n  display_name: Ship\n");
  await store.save(manual, "ship");
  expect(Bun.YAML.parse(await read(codex))).toEqual({
    interface: { display_name: "Ship" },
    policy: { allow_implicit_invocation: false },
  });
  await store.save(ship, "ship");
  expect(Bun.YAML.parse(await read(codex))).toEqual({ interface: { display_name: "Ship" } });
});

test("a copied skill waits for its command with both agents when one was told to", async () => {
  await write(
    ".claude/skills/one/SKILL.md",
    "---\nname: one\ndescription: x\ndisable-model-invocation: true\n---\nBody",
  );
  await write(".codex/skills/two/SKILL.md", "---\nname: two\ndescription: x\n---\nBody");
  await write(".codex/skills/two/agents/openai.yaml", "policy:\n  allow_implicit_invocation: false\n");
  const found = await store.found();
  expect(found.map(({ automatic }) => automatic)).toEqual([false, false]);
  await store.add(found.map(({ folder }) => folder));
  for (const name of ["one", "two"]) {
    const { header } = parseSkill(await read(`own/skills/${name}/SKILL.md`));
    expect(header["disable-model-invocation"]).toBe(true);
    expect(await read(`own/skills/${name}/agents/openai.yaml`)).toContain("false");
  }
});

test("refuses a name that is taken or leads out of the folder", async () => {
  await store.save(ship);
  await expect(store.save(ship)).rejects.toThrow("already a skill");
  for (const name of ["../out", "a/b", "", "Ship", "compact"])
    await expect(store.save({ ...ship, name })).rejects.toThrow();
  for (const name of ["..", ".", "gone", undefined]) {
    await expect(store.remove(name)).rejects.toThrow("gone");
    await expect(store.read(name)).rejects.toThrow("gone");
    await expect(store.save({ ...ship, name: "new" }, name ?? null)).rejects.toThrow("gone");
  }
  expect((await store.list()).map(({ name }) => name)).toEqual(["ship"]);
});

test("finds the agents' skills once each, and copies the ones asked for", async () => {
  const review = "---\nname: review\ndescription: Reads a diff\n---\nBody";
  await write(".claude/skills/review/SKILL.md", review);
  await write(".claude/skills/review/notes/list.md", "More");
  await write(".agents/skills/review/SKILL.md", review);
  await write(".codex/skills/Ship it/SKILL.md", "---\r\nname: Ship: it\r\n---\r\nBody");
  await write(".codex/skills/.system/creator/SKILL.md", "---\nname: creator\n---\n");
  await write(".claude/skills/empty/README.md", "Not a skill");
  const found = await store.found();
  expect(found).toEqual([
    {
      name: "review",
      description: "Reads a diff",
      automatic: true,
      agents: ["claude", "codex"],
      folder: join(home, ".claude/skills/review"),
    },
    {
      name: "ship-it",
      description: "",
      automatic: true,
      agents: ["codex"],
      folder: join(home, ".codex/skills/Ship it"),
    },
  ]);
  expect(await store.add([join(home, "elsewhere")])).toEqual([]);
  await store.add(found.map(({ folder }) => folder));
  expect(await store.read("review")).toMatchObject({
    body: "Body\n",
    files: [{ path: "notes/list.md", text: "More" }],
  });
  expect(parseSkill(await read("own/skills/ship-it/SKILL.md")).name).toBe("ship-it");
  expect(await read(".claude/skills/review/SKILL.md")).toBe(review);

  // Adding again leaves what the user changed here.
  await store.save({ ...ship, name: "review" }, "review");
  await store.add(found.map(({ folder }) => folder));
  expect((await store.read("review")).description).toBe(ship.description);
});

test("reads headers that Claude Code takes although they are no valid YAML", async () => {
  await write(".claude/skills/a/SKILL.md", "---\nname: ask\ndescription: Use when: asked\r\n---\n");
  await write(
    ".claude/skills/b/SKILL.md",
    '---\nargument-hint: [file] [mode]\ndescription: "Reads it"\n---\n',
  );
  expect((await store.found()).map(({ name, description }) => [name, description])).toEqual([
    ["a", "Use when: asked"],
    ["b", "Reads it"],
  ]);
});

test("a failed import removes its draft and leaves the original skill intact", async () => {
  const source = ".claude/skills/manual";
  await write(`${source}/SKILL.md`, "---\ndisable-model-invocation: true\n---\nBody");
  // The policy needs agents/openai.yaml, but the imported skill has a file called agents.
  await write(`${source}/agents`, "keep me");
  const [skill] = await store.found();
  const failure = await Effect.runPromise(Effect.flip(store.add.effect([skill.folder])));
  expect(failure).toMatchObject({ _tag: "SkillFileError", operation: "write" });
  if (failure._tag === "SkillFileError") expect(skillPublicError(failure)).toBe(failure.cause);
  expect(await readdir(join(home, "own/skills"))).toEqual([]);
  expect(await read(`${source}/agents`)).toBe("keep me");
  await rm(join(home, source, "agents"));
  expect(await store.add([skill.folder])).toMatchObject([{ name: "manual", automatic: false }]);
});

test("follows the folders the agents were given", () => {
  expect(agentConfigs({ CLAUDE_CONFIG_DIR: "/c", CODEX_HOME: "/x" }, home)).toEqual({
    claude: { servers: join("/c", ".claude.json"), skills: [join("/c", "skills")] },
    codex: {
      servers: join("/x", "config.toml"),
      skills: [join("/x", "skills"), join(home, ".agents/skills")],
    },
  });
});
