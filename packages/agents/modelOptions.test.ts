import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { catalogEntries, claudeModels, codexModels } from "./catalog";
import { claudeOptionModels, codexCache } from "./fixtures/fake-options";
import { runAgentWith, type Provider, type RunInput } from "./index";
import { findModel, optionsFor, STANDARD, threadSpeed, windowsOf } from "./modelOptions";

const fake = join(import.meta.dir, "fixtures", "fake-cli.ts");
const command = (provider: Provider, mode: string) => [process.execPath, fake, provider, mode];
/** What the CLI was sent, as the fake one repeats it. */
async function sent(
  provider: Provider,
  extra: Partial<RunInput>,
  mode = provider === "claude" ? "options" : "ok",
) {
  let text = "";
  await runAgentWith(
    {
      provider,
      cwd: import.meta.dir,
      prompt: "hi",
      access: "full-access",
      signal: AbortSignal.timeout(20000),
      ...extra,
    },
    (event) => event.type === "text" && (text += event.value),
    command(provider, mode),
  );
  return text;
}

test("a Codex model has the speeds its cache lists, and starts at the one in the user's settings", async () => {
  const home = await mkdtemp(join(tmpdir(), "wcb-speeds-"));
  const list = async () =>
    (await codexModels({ command: [], env: { CODEX_HOME: home } })).map(({ speeds, speed }) => [
      speeds?.map(({ id }) => id),
      speed,
    ]);
  try {
    await Bun.write(join(home, "models_cache.json"), JSON.stringify(codexCache));
    expect(await list()).toEqual([
      [["priority", "ultrafast"], undefined],
      [undefined, undefined],
    ]);
    // Codex still takes the older name of the tier there.
    await Bun.write(join(home, "config.toml"), 'service_tier = "fast"');
    expect((await list())[0][1]).toBe("priority");
    await Bun.write(join(home, "config.toml"), "not toml =");
    expect((await list())[0][1]).toBeUndefined();
  } finally {
    await rm(home, { recursive: true, force: true });
  }
  const old = [{ visibility: "list", slug: "a", display_name: "A", additional_speed_tiers: ["fast"] }];
  expect(catalogEntries("codex", old, { tier: "fast" })[0]).toMatchObject({
    speeds: [{ id: "fast", name: "Fast" }],
    speed: "fast",
  });
});

test("Claude has Fast mode for the models and accounts that its CLI names", async () => {
  const having = async (option: "speeds" | "ultracode", env = {}) =>
    (await claudeModels({ command: command("claude", "options"), env }))
      .filter((model) => model[option])
      .map(({ id }) => id);
  expect(await having("speeds")).toEqual(["claude-fable-5-2"]);
  expect(await having("speeds", { FAKE_NO_FAST: "1" })).toEqual([]);
  // Workflows need the level xhigh, which an older model lacks.
  expect(await having("ultracode")).toEqual(["claude-opus-5-6", "claude-fable-5-2"]);
  expect(await having("ultracode", { FAKE_NO_WORKFLOWS: "1" })).toEqual([]);
});

test("a thread runs at a speed its model has, and leaves the rest to the CLI", () => {
  const [astra, luna] = catalogEntries("codex", codexCache.models, { tier: "fast" });
  expect(threadSpeed(astra, undefined)?.id).toBe("priority");
  expect(threadSpeed(astra, STANDARD)?.name).toBe("Standard");
  expect(threadSpeed(luna, "priority")).toBeUndefined();
  const access = "full-access";
  expect(optionsFor(astra, { access }).speed).toBeUndefined();
  expect(optionsFor(astra, { access, speed: "ultrafast" }).speed).toBe("ultrafast");
  expect(optionsFor(luna, { access, speed: "ultrafast" }).speed).toBeUndefined();
});

test("Ultracode reaches Claude in Full access only, and its workflows run to their end", async () => {
  const [opus] = catalogEntries("claude", claudeOptionModels, { ultracode: true });
  const chosen = { ultracode: true, access: "full-access" } as const;
  expect(optionsFor(opus, chosen).ultracode).toBe(true);
  expect(optionsFor(opus, { ...chosen, access: "auto" }).ultracode).toBeUndefined();
  expect(optionsFor({ ...opus, ultracode: undefined }, chosen).ultracode).toBeUndefined();
  expect(await sent("claude", { ...chosen, speed: "fast" })).toContain(
    '|settings={"fastMode":true,"ultracode":true}|',
  );
  expect(await sent("claude", { ...chosen, access: "auto" })).not.toContain("settings=");
  expect(await sent("claude", chosen, "workflow")).toBe("The workflow runs\n\nThe workflow found it");
});

test("a model with two context windows is listed once and found by both IDs", () => {
  const entry = (value: string, displayName: string) => ({ value, displayName });
  const models = catalogEntries("claude", [
    entry("claude-sonnet-4-6[1m]", "Sonnet 4.6 (1M context)"),
    entry("claude-sonnet-4-6", "Sonnet 4.6"),
    entry("claude-opus-5-6", "Opus 5.6"),
  ]);
  expect(models.map(({ name }) => name)).toEqual(["Sonnet 4.6", "Opus 5.6"]);
  expect(findModel(models, "claude-sonnet-4-6")).toBe(models[0]);
  expect(findModel(models, "claude-sonnet-4-6[1m]")).toBe(models[0]);
  expect(findModel(models, "claude-opus-4-6")).toBeUndefined();
  expect(windowsOf("claude-opus-4-6").map(({ id }) => id)).toEqual([
    "claude-opus-4-6",
    "claude-opus-4-6[1m]",
  ]);
  expect(windowsOf("claude-opus-5-6")).toEqual([]);
});

test("the speed reaches the CLI in every permission mode", async () => {
  for (const access of ["read-only", "approval-required", "full-access"] as const) {
    expect(await sent("claude", { access, speed: "fast" })).toContain('|settings={"fastMode":true}|');
    expect(await sent("codex", { access, speed: "ultrafast" })).toContain('"serviceTier":"ultrafast"');
  }
  expect(await sent("codex", { speed: STANDARD })).toContain('"serviceTier":"default"');
  expect(await sent("codex", {})).not.toContain("serviceTier");
  expect(await sent("claude", { speed: STANDARD })).not.toContain("settings=");
  expect(sent("codex", { speed: "a b" })).rejects.toThrow("Invalid speed");
});
