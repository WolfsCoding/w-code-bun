import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { runAgentWith, type AgentEvent } from "@w-code/agents";
import { firstAccount, refOf, type AccountRef } from "@w-code/agents/accounts";
import { fakeSource, withoutClis } from "@w-code/agents/fixtures/source";
import { noSecrets } from "../mcp/mcp";
import { accountStore } from "./accounts";
import { cliTools } from "./clis";
import { agentRegistry, installedAgent } from "./registry";

let folder: string;
let root: string;
let restore: () => void;
let source: ReturnType<typeof fakeSource>;
let db: Database;
let accounts: ReturnType<typeof accountStore>;
let registry: ReturnType<typeof agentRegistry>;
let clis: ReturnType<typeof cliTools>;
let allowed: boolean;
/** Also what a restart of the app does. */
function open() {
  accounts = accountStore(
    ...([db, noSecrets, join(folder, "accounts"), () => false, () => true] as const),
    (agent) => installedAgent(root, agent),
  );
  registry = agentRegistry({ root, accounts, allowed: () => allowed, source: source.redirect });
  clis = cliTools({ accounts, registry, source: source.redirect, changed: () => {} });
}
beforeEach(async () => {
  allowed = true;
  folder = await mkdtemp(join(tmpdir(), "wcb registry "));
  root = join(folder, "agents");
  restore = withoutClis(folder);
  source = fakeSource();
  db = new Database(":memory:");
  open();
});
afterEach(async () => {
  await clis.close();
  registry.close();
  db.close();
  source.stop();
  restore();
  await rm(folder, { recursive: true, force: true, maxRetries: 5 });
});
/** The message of a promise that must fail. */
const failureOf = (work: Promise<unknown>) =>
  work.then(
    () => "It did not fail.",
    (error: Error) => error.message,
  );
const account = (id: string) => accounts.entries().find((entry) => entry.registry === id)!;
async function runs(id: string, kind: string) {
  const entry = account(id);
  const { actions } = await clis.info(entry.id);
  await clis.start(entry.id, actions.find((action) => action.kind === kind)!.command);
  let run = await clis.watch(0);
  while (run?.status === "running") run = await clis.watch(run.version);
  return run!;
}
async function answer(ref: AccountRef) {
  const events: AgentEvent[] = [];
  const signal = new AbortController().signal;
  await runAgentWith(
    { ...ref, cwd: folder, prompt: "hi", access: "full-access", signal },
    (event) => events.push(event),
    await accounts.launch(ref),
  );
  return events.flatMap((event) => (event.type === "text" ? [event.value] : [])).join("");
}

test("a private Codex install is shared while sign-in folders stay separate", async () => {
  for (const name of ["personal", "work"]) {
    await accounts.save({
      ...firstAccount("codex"),
      id: undefined,
      name,
      requestedId: name,
      managedCodex: true,
    });
  }
  const install = (await clis.info("personal")).actions.find((action) => action.kind === "install")!;
  await clis.start("personal", install.command);
  let progress = await clis.watch(0);
  while (progress?.status === "running") progress = await clis.watch(progress.version);
  expect(progress).toMatchObject({ status: "done" });
  const personal = await accounts.launch({ provider: "codex", account: "personal" });
  const work = await accounts.launch({ provider: "codex", account: "work" });
  expect(personal.command).toEqual(work.command);
  expect(personal.env?.CODEX_HOME).toBe(join(folder, "accounts", "personal"));
  expect(work.env?.CODEX_HOME).not.toBe(personal.env?.CODEX_HOME);
  expect(accounts.managed(accounts.byId("personal"))).toBe(true);
  expect((await clis.info("work")).actions.some((action) => action.kind === "signIn")).toBe(true);
  expect(accounts.entries().find((entry) => entry.id === "codex")?.installed).toBe(false);
});

test("registry agents can use a stable instance ID independent of the registry name", async () => {
  await registry.add("parrot", "work-parrot");
  expect(account("parrot").id).toBe("work-parrot");
});

test("adds an agent from an archive, signs in to it and talks to it", async () => {
  expect((await registry.list()).map(({ id, added }) => [id, added])).toEqual([
    ["parrot", false],
    ["heron", false],
    ["magpie", false],
  ]);
  const both = Promise.all([registry.add("parrot"), registry.add("parrot")]);
  expect((await registry.list())[0]).toMatchObject({ added: false, adding: true });
  await both;
  expect((await registry.list())[0]).toMatchObject({ added: true, adding: false });
  expect(source.asked.filter((path) => path.endsWith(".zip"))).toHaveLength(1);
  const entry = account("parrot");
  expect(entry).toMatchObject({ name: "Parrot", enabled: true, installed: true, binary: "" });
  expect(await failureOf(registry.add("parrot"))).toContain("already added");

  expect(await failureOf(answer(refOf(entry)))).toContain("Sign in under Settings");
  const info = await clis.info(entry.id);
  expect(info.version).toBe("1.0.0");
  expect(info.actions.map(({ label }) => label)).toEqual(["Sign in with Example"]);
  const run = await runs("parrot", "signIn");
  expect(run).toMatchObject({ status: "done", input: false });
  expect(run.output).toContain("Opened https://agents.example/login");
  expect(await answer(refOf(entry))).toContain("new with model large");
});

test("adds an agent from npm, with its variables and without the project's settings", async () => {
  await registry.add("heron");
  await runs("heron", "signIn");
  const ref = refOf(account("heron"));
  // A project could start a program of its own with these.
  await Bun.write(join(folder, "bunfig.toml"), 'preload = ["./own.js"]');
  await Bun.write(join(folder, "own.js"), "process.exit(9)");
  expect(await answer(ref)).toContain("Key: heron.");
});

test("refuses a file that is not the one in the list, and leaves nothing behind", async () => {
  expect(await failureOf(registry.add("magpie"))).toContain("not the file the ACP Registry names");
  expect(await readdir(join(root, "magpie"))).toEqual([]);
  expect(accounts.entries().some((entry) => entry.registry)).toBe(false);
  expect(await failureOf(registry.add("opencode"))).toContain("no longer has this agent");
  allowed = false;
  expect(await failureOf(registry.add("parrot"))).toContain("not allowed");
});

test("updates in a folder of its own, and deletes what is not used at the next start", async () => {
  await registry.add("parrot");
  const { id } = account("parrot");
  const old = registry.installed("parrot")!.path;
  source.registry.version = "1.1.0";
  registry.close();
  open();
  expect(await clis.info(id)).toMatchObject({ version: "1.0.0", latest: "1.1.0" });
  const run = await runs("parrot", "update");
  expect(run).toMatchObject({ status: "done", label: "Update Parrot" });
  expect(run.output).toContain("Installed Parrot 1.1.0.");
  const { version, path } = registry.installed("parrot")!;
  expect(version).toBe("1.1.0");
  expect((await clis.info(id)).latest).toBeUndefined();
  // A turn that started before goes on with the old one.
  expect(existsSync(old)).toBe(true);
  await registry.prune();
  expect([existsSync(old), existsSync(path)]).toEqual([false, true]);
  await accounts.remove(id);
  await registry.prune();
  expect(await readdir(join(root, "parrot"))).toEqual([]);
});

test("an edited account keeps its agent, and a program of the user's goes before it", async () => {
  await registry.add("parrot");
  const { installed: _, ...entry } = account("parrot");
  await accounts.save({ ...entry, name: "Polly", registry: "heron", args: ["--loud"] });
  const { command, args } = await accounts.launch(refOf(entry));
  expect([command, args]).toEqual([[registry.installed("parrot")!.path], ["acp", "--loud"]]);
  await accounts.save({ ...entry, binary: process.execPath, args: ["acp"] });
  expect(await accounts.launch(refOf(entry))).toMatchObject({
    command: [process.execPath],
    args: ["acp"],
  });
  // Only the host makes an account from an agent.
  const made = { ...entry, id: undefined, name: "Other", registry: "parrot" };
  expect(await failureOf(accounts.save(made))).toContain("Enter the command");
});

test("concurrent registry lookups share a failed request and retry on the next lookup", async () => {
  registry.close();
  let attempts = 0;
  registry = agentRegistry({
    root,
    accounts,
    allowed: () => true,
    source: (url) => source.redirect(++attempts === 1 ? "https://missing" : url),
  });
  const errors = await Promise.all([failureOf(registry.list()), failureOf(registry.find("parrot"))]);
  expect(errors[0]).toContain("answered with 404");
  expect(errors[1]).toBe(errors[0]);
  expect(attempts).toBe(1);
  expect((await registry.find("parrot")).version).toBe("1.0.0");
  expect(attempts).toBe(2);
});

test("cancelling a download cleans the new version before releasing the install lock", async () => {
  await registry.add("parrot");
  const before = registry.installed("parrot");
  const directory = join(root, "parrot");
  const kept = await readdir(directory);
  const stop = new AbortController();
  const install = registry.install("parrot", stop.signal, (line) => {
    if (line.startsWith("\r")) stop.abort();
  });
  await expect(install).rejects.toMatchObject({ name: "AbortError" });
  expect(stop.signal.aborted).toBeTrue();
  expect(await readdir(directory)).toEqual(kept);
  expect(registry.installed("parrot")).toEqual(before);
  await registry.install("parrot", new AbortController().signal);
  expect(registry.installed("parrot")!.path).not.toBe(before!.path);
});
