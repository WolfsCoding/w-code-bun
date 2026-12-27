import { Database } from "bun:sqlite";
import { afterAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture } from "@w-code/testing/fixture";
import type { RunInput } from "@w-code/agents";
import { startHost } from "@w-code/server";
import { preferenceStore } from "@w-code/server/system/preferences";
import { baseline, defaults, resolvePreferences } from "@w-code/preferences";
import type { Info } from "@w-code/contracts";
import type { TaskList, TaskSettings } from "@w-code/tasks";
import { isDecided, type Policy } from ".";
import { parsePolicy, PolicyError, readPolicy } from "./read";
import { readMachineString } from "./registry";

const folder = await realpath(await mkdtemp(join(tmpdir(), "wcb-policy-")));
afterAll(() => rm(folder, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 }));
await Bun.write(join(folder, "web/index.html"), "");

const policy = (value: object = {}) =>
  JSON.stringify({ schemaVersion: 1, organization: "Orbit Labs", ...value });
const saved = async (name: string, text: string) => {
  const file = join(folder, name);
  await Bun.write(file, text);
  return file;
};

test("a computer without a policy is not managed", () => {
  expect(
    readPolicy({ file: join(folder, "none/policy.json"), registry: () => undefined }),
  ).toBeUndefined();
});

test("a policy is read from its file or from Group Policy, never from both", async () => {
  // Notepad and PowerShell write a byte order mark.
  const file = await saved("policy.json", "\uFEFF" + policy());
  expect(readPolicy({ file })?.organization).toBe("Orbit Labs");
  const none = join(folder, "none.json");
  expect(
    readPolicy({ file: none, registry: () => policy({ organization: "Registry" }) })?.organization,
  ).toBe("Registry");
  expect(() => readPolicy({ file, registry: () => policy() })).toThrow("only one can apply");
});

test("a policy that cannot be read stops the start instead of being ignored", async () => {
  await mkdir(join(folder, "folder.json"));
  expect(() => readPolicy({ file: join(folder, "folder.json") })).toThrow(PolicyError);
  const file = await saved("broken.json", "{");
  expect(() => readPolicy({ file })).toThrow(`${file}: it is not valid JSON`);
  expect(() =>
    readPolicy({
      file: join(folder, "none.json"),
      registry() {
        throw Error("the registry cannot be read (Windows error 5)");
      },
    }),
  ).toThrow("Windows error 5");
});

test.each([
  ["another version", { schemaVersion: 2 }, '"schemaVersion" must be 1'],
  ["no organization", { organization: " " }, '"organization" needs a name'],
  ["an unknown part", { telemetry: false }, '"telemetry"'],
  ["an unknown limit", { limits: { clients: [] } }, '"clients"'],
  ["an unknown setting", { settings: { nope: { value: 1, locked: true } } }, '"nope"'],
  ["a user's own data", { settings: { bindings: { value: {}, locked: true } } }, '"bindings"'],
  ["no locked", { settings: { fontSize: { value: 14 } } }, '"fontSize" needs'],
  ["a value out of range", { settings: { fontSize: { value: 900, locked: true } } }, "900"],
  ["a custom theme", { settings: { darkTheme: { value: "mine", locked: true } } }, '"mine"'],
  ["a mode that does not exist", { limits: { maxAccess: "root" } }, '"root"'],
  ["no agent at all", { limits: { providers: [] } }, '"providers"'],
  ["an unsafe link", { supportUrl: "javascript:alert(1)" }, '"supportUrl"'],
  [
    "a default above the limit",
    {
      settings: { defaultAccess: { value: "full-access", locked: false } },
      limits: { maxAccess: "approval-required" },
    },
    '"defaultAccess" is above "maxAccess"',
  ],
])("a policy with %s is refused", (_, value, reason) => {
  expect(() => parsePolicy(policy(value))).toThrow(reason);
});

test("old language choices are ignored without losing other preferences or policy locks", () => {
  using db = new Database(":memory:");
  const fontSize = { value: 16, locked: true };
  const old = parsePolicy(policy({ settings: { language: { value: "de", locked: true }, fontSize } }));
  expect(old.settings).toEqual({ fontSize });
  const prefs = preferenceStore(db, (root) => root, undefined, old);
  db.run("INSERT INTO preferences VALUES (?, ?)", ["device", JSON.stringify({ language: "fr", fontSize: 20 })]);
  expect(prefs.read().device).toEqual({ fontSize: 20 });
  expect(resolvePreferences(prefs.read()).fontSize).toBe(16);
});

const managed = parsePolicy(
  policy({
    settings: {
      fontSize: { value: 16, locked: true },
      wordWrap: { value: !defaults.wordWrap, locked: false },
      claudeModel: { value: "opus", locked: true },
    },
    limits: { maxAccess: "auto-accept-edits", providers: ["claude"] },
  }),
);

test("a locked value wins, a default gives way, and the user's own values survive the policy", () => {
  using db = new Database(":memory:");
  const own = preferenceStore(db, (root) => root);
  own.update("device", { fontSize: 20, defaultAccess: "full-access" });
  own.update("project", { claudeModel: "sonnet" }, "A");
  const prefs = preferenceStore(db, (root) => root, undefined, managed);
  expect(resolvePreferences(prefs.read("A"))).toMatchObject({
    fontSize: 16,
    claudeModel: "opus",
    wordWrap: !defaults.wordWrap,
    // Limits hold for settings the policy does not name.
    defaultAccess: "auto-accept-edits",
    defaultProvider: "claude",
    textProvider: "claude",
  });
  expect(() => prefs.update("device", { fontSize: 12 })).toThrow("Orbit Labs manages this setting.");
  expect(() => prefs.update("project", { claudeModel: "haiku" }, "A")).toThrow("Orbit Labs");
  prefs.update("device", { wordWrap: defaults.wordWrap });
  expect(resolvePreferences(prefs.read("A")).wordWrap).toBe(defaults.wordWrap);
  // Without the policy everything is back.
  expect(resolvePreferences(own.read("A"))).toMatchObject({ fontSize: 20, claudeModel: "sonnet" });
});

test("restoring defaults goes back to what the policy sets", () => {
  expect(baseline(managed)).toMatchObject({ fontSize: 16, wordWrap: !defaults.wordWrap });
  expect(baseline()).toEqual(defaults);
  expect(isDecided(managed, "defaultProvider")).toBeTrue();
  expect(isDecided(managed, "defaultAccess")).toBeFalse();
});

test("a policy can name every agent, and settings never point at one it leaves out", () => {
  const stored = (providers: string[], device: object = {}) => ({
    device,
    project: {},
    policy: parsePolicy(policy({ limits: { providers } })),
  });
  // Kiro writes no titles, so the texts stay with the thread's agent.
  expect(resolvePreferences(stored(["kiro"]))).toMatchObject({
    defaultProvider: "kiro",
    textProvider: "thread",
  });
  const chosen = {
    defaultProvider: "codex",
    textProvider: "codex",
    guideProvider: "codex",
    guideModel: "gpt-test",
  };
  expect(resolvePreferences(stored(["claude", "acp"], chosen))).toMatchObject({
    defaultProvider: "last",
    textProvider: "thread",
    guideProvider: "text",
    guideModel: "",
  });
});

async function open(policy: Policy) {
  const project = await fixture();
  const runs: RunInput[] = [];
  const host = startHost({
    ...project,
    assets: join(folder, "web"),
    policy,
    async run(input, emit) {
      runs.push(input);
      emit({ type: "text", value: "Done." });
    },
  });
  const post = (name: string, body: unknown) =>
    fetch(host.origin + "/api/" + name, {
      method: "POST",
      headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
      body: JSON.stringify(body),
    });
  return {
    post,
    runs,
    root: project.root,
    async [Symbol.asyncDispose]() {
      await host.close();
      await rm(project.profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
    },
  };
}

test("the host refuses a turn beyond the limits, whatever page asks for it", async () => {
  await using host = await open(managed);
  const info = (await (await host.post("init", [])).json()) as Info;
  expect(info.policy?.organization).toBe("Orbit Labs");
  expect(info.providers.codex).toBeFalse();
  const { runs, post } = host;
  const job = {
    workspace: info.projects[0].id,
    id: "thread",
    turnId: "turn",
    prompt: "Hello",
    provider: "claude",
    model: "",
    access: "auto-accept-edits",
  };
  const refused = async (change: object) => {
    const response = await post("run", { ...job, ...change });
    expect(response.ok).toBeFalse();
    return response.text();
  };
  expect(await refused({ access: "full-access" })).toContain(
    "Orbit Labs does not allow this permission mode",
  );
  expect(await refused({ provider: "codex" })).toContain("Orbit Labs does not allow this agent");
  expect(runs).toEqual([]);
  const allowed = await post("run", job);
  expect(await allowed.text()).toContain("Done.");
  expect(runs).toHaveLength(1);
});

test("a scheduled task from before the policy is skipped and says why", async () => {
  await using host = await open(managed);
  const info = (await (await host.post("init", [])).json()) as Info;
  const task: TaskSettings = {
    name: "Morning review",
    prompt: "Review the open pull requests.",
    project: info.projects[0].id,
    provider: "claude",
    model: "",
    access: "full-access",
    schedule: { kind: "interval", minutes: 30 },
    enabled: true,
  };
  const created = (await (await host.post("saveTask", [task])).json()) as TaskList;
  const { version } = await (await host.post("taskEvents", [-1])).json();
  const next = host.post("taskEvents", [version]);
  await host.post("runTask", [created.tasks[0].id]);
  await next;
  const { tasks } = (await (await host.post("tasks", [])).json()) as TaskList;
  expect(tasks[0].runs).toMatchObject([
    { outcome: "skipped", reason: expect.stringContaining("Orbit Labs does not allow this") },
  ]);
  expect(host.runs).toEqual([]);
});

test("the host turns W Connect off and saves no locked setting", async () => {
  await using host = await open({ ...managed, limits: { connect: false } });
  expect(await (await host.post("connect", [{ type: "state" }])).text()).toContain(
    "Orbit Labs does not allow W Connect.",
  );
  const response = await host.post("preferences", ["device", { fontSize: 12 }]);
  expect(response.ok).toBeFalse();
  expect(await response.text()).toContain("Orbit Labs manages this setting.");
});

// Reads one value every Windows has. Nothing here writes to the registry.
test.if(process.platform === "win32")("a machine value is read from the registry", () => {
  const windows = "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion";
  expect(readMachineString(windows, "ProductName")).toStartWith("Windows");
  expect(readMachineString(windows, "WCodeBunMissing")).toBeUndefined();
  expect(readMachineString("SOFTWARE\\WCodeBunMissing", "Policy")).toBeUndefined();
  expect(() => readMachineString(windows, "CurrentMajorVersionNumber")).toThrow("not a string");
});
