import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { defaults, textModels } from "@w-code/preferences";
import type { PullDetail } from "@w-code/pulls/model";
import type { PullProvider } from "@w-code/pulls/provider";
import { pullGuides } from "./guides";
import { textWriter } from "./texts";

const pull = { repository: "northstar/orbit", number: 7, url: "https://example.invalid/7" };
const job = { thread: "a", provider: "codex" as const, settings: defaults };
const files = Array.from({ length: 31 }, (_, i) => ({
  filename: i ? `src/${i}.ts` : ".env",
  additions: 1,
  deletions: 0,
  patch: "@@ -0,0 +1 @@\n+line " + i,
}));
function setup({ heads = ["one"], stops = '[{"title":"Everything"}]' } = {}) {
  const prompts: string[] = [];
  const models: string[] = [];
  const read = async () => ({
    ...pull,
    title: "Search",
    body: "",
    threads: [],
    changedFiles: files.length,
    sha: heads.length > 1 ? heads.shift() : heads[0],
  });
  const service = {
    detail: read as unknown as () => Promise<PullDetail>,
    files: async (_, page) => files.slice((page - 1) * 30, page * 30),
  } as Partial<PullProvider> as PullProvider;
  const texts = textWriter(
    async ({ prompt, keys, provider, model }) => {
      prompts.push(prompt);
      models.push(provider + " " + model);
      return Object.fromEntries(keys.map((key) => [key, stops])) as Record<
        (typeof keys)[number],
        string
      >;
    },
    () => {},
  );
  return { guides: pullGuides(new Database(":memory:"), texts), service, prompts, models };
}

test("a guide uses the model and instructions set for guides, or those of the other texts", async () => {
  const { guides, service, prompts, models } = setup();
  const write = (patch: Partial<typeof defaults>) =>
    guides.write(service, pull, {
      ...job,
      settings: { ...defaults, claudeTextModel: "small", ...patch },
    });
  await write({});
  await write({ guideProvider: "claude" });
  await write({ guideProvider: "claude", guideModel: "large", guideInstructions: "Tests last." });
  expect(models).toEqual([`codex ${textModels.codex}`, "claude small", "claude large"]);
  expect(prompts.map((prompt) => prompt.includes("Tests last."))).toEqual([false, false, true]);
});

test("a guide covers all pages of files and is kept until it is written again", async () => {
  const { guides, service, prompts } = setup();
  expect(guides.read(pull.url)).toBeNull();
  const guide = await guides.write(service, pull, job);
  expect(guide).toMatchObject({ sha: "one", hidden: [".env"], partial: false });
  expect(guide.stops.map(({ title }) => title)).toEqual(["Everything", "Other files"]);
  expect(prompts[0]).toContain("+line 30");
  expect(prompts[0]).not.toContain("+line 0");
  expect(guides.read(pull.url)).toEqual(guide);
});

test("commits that arrive while the files are read, or an empty answer, keep the last guide", async () => {
  const moved = setup({ heads: ["one", "two"] });
  await expect(moved.guides.write(moved.service, pull, job)).rejects.toThrow("New commits arrived");
  const empty = setup({ stops: "[]" });
  await expect(empty.guides.write(empty.service, pull, job)).rejects.toThrow("no usable guide");
  expect(empty.guides.read(pull.url)).toBeNull();
  expect(moved.prompts).toEqual([]);
});
