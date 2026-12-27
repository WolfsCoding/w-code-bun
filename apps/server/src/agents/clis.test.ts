import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import * as Effect from "effect/Effect";
import { firstAccount } from "@w-code/agents/accounts";
import type { CliRun } from "@w-code/agents/clis";
import { fakeProgram } from "@w-code/agents/fixtures/program";
import { fakeSource, withoutClis } from "@w-code/agents/fixtures/source";
import { accountStore } from "./accounts";
import { cliPublicError, cliTools, isNewer, plainOutput, useCli } from "./clis";
import { noSecrets } from "../mcp/mcp";

let folder: string;
let restore: () => void;
let source: ReturnType<typeof fakeSource>;
let db: Database;
let accounts: ReturnType<typeof accountStore>;
let clis: ReturnType<typeof cliTools>;
let changed: string[];
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "wcb-clis-"));
  restore = withoutClis(folder);
  process.env.FAKE_CLI_VERSION = join(folder, "version");
  source = fakeSource();
  db = new Database(":memory:");
  accounts = accountStore(db, noSecrets, join(folder, "accounts"), () => false);
  changed = [];
  clis = cliTools({ accounts, source: source.redirect, changed: (id) => void changed.push(id) });
});
afterEach(async () => {
  await clis.close();
  db.close();
  source.stop();
  delete process.env.FAKE_CLI_VERSION;
  restore();
  await rm(folder, { recursive: true, force: true, maxRetries: 5 });
});
async function until(reached: (run: CliRun) => boolean) {
  let run = await clis.watch(0);
  while (run && !reached(run)) {
    if (run.status !== "running") throw Error(`${run.status}: ${run.problem}\n${run.output}`);
    run = await clis.watch(run.version);
  }
  return run!;
}
const finished = () => until((run) => run.status !== "running");
const commandOf = async (id: string, kind: string) =>
  (await clis.info(id)).actions.find((action) => action.kind === kind)!.command;

test("the CLI error mapper exposes the account error used by Promise callers", async () => {
  const failure = await Effect.runPromise(Effect.flip(clis.info.effect("missing")));
  expect(failure._tag).toBe("SetupIOError");
  const message = "This account no longer exists.";
  expect(cliPublicError(failure)).toMatchObject({ message });
  await expect(clis.info("missing")).rejects.toThrow(message);
});

test("installs a missing CLI with the command it showed, and finds it without a restart", async () => {
  for (const provider of ["claude", "codex"] as const) {
    const { actions } = await clis.info(provider);
    expect(actions).toHaveLength(1);
    const [install] = actions;
    expect(install.command).toContain(install.source);
    const script = new URL(install.source).pathname;
    expect(source.asked).not.toContain(script);
    await expect(clis.start(provider, install.command + " ")).rejects.toThrow("changed");
    await clis.start(provider, install.command);
    expect(await finished()).toMatchObject({ status: "done", output: `Installing ${provider}\n` });
    expect(source.asked).toContain(script);
    expect(await clis.info(provider)).toMatchObject({
      version: "1.0.0",
      latest: "2.0.0",
      signedIn: false,
    });
  }
  expect(changed).toEqual(["claude", "codex"]);
});

test("installs an agent whose only installer is a Bash script", async () => {
  await accounts.save({ ...firstAccount("opencode"), enabled: true });
  await clis.start("opencode", await commandOf("opencode", "install"));
  expect(await finished()).toMatchObject({ status: "done", output: "Installing opencode\n" });
  const { version, actions } = await clis.info("opencode");
  expect(version).toBe("1.0.0");
  // Its sign-in is a menu, which only a terminal can show.
  expect(actions.map(({ kind }) => kind)).toEqual(["update"]);
});

test("a failed installer says so and leaves the provider missing", async () => {
  await clis.close();
  clis = cliTools({ accounts, source: (url) => source.redirect(url) + ".gone", changed: () => {} });
  await clis.start("claude", await commandOf("claude", "install"));
  expect(await finished()).toMatchObject({ status: "failed" });
  expect((await clis.info("claude")).actions[0].kind).toBe("install");
});

test("signs one account in without the others, and never shows the code", async () => {
  const binary = await fakeProgram(folder, "claude", "claude", "account");
  const entries = await accounts.save({
    ...firstAccount("claude"),
    id: undefined,
    name: "Work",
    binary,
  });
  await accounts.save({ ...firstAccount("claude"), binary });
  const { id } = entries.find((entry) => entry.name === "Work")!;
  const signIn = (await clis.info(id)).actions.find((action) => action.kind === "signIn")!;
  expect(signIn.folder).toBe(`CLAUDE_CONFIG_DIR=${join(folder, "accounts", id)}`);

  await clis.start(id, signIn.command);
  await until((run) => run.output.endsWith("Paste the code here > "));
  await expect(clis.start(id, signIn.command)).rejects.toThrow("Wait for");
  clis.answer("bad-code-123");
  const failed = await finished();
  expect(failed.status).toBe("failed");
  expect(failed.output).toContain("Invalid code");

  await clis.start(id, signIn.command);
  await until((run) => run.output.endsWith("Paste the code here > "));
  clis.answer("good-code-123");
  const done = await finished();
  expect(done.status).toBe("done");
  expect(done.output).toStartWith("Open this link to sign in: https://claude.ai/");
  expect(done.output).not.toContain("good-code");
  expect(await clis.info(id)).toMatchObject({ signedIn: true, user: "sam@example.com" });
  expect(await clis.info("claude")).toMatchObject({ signedIn: false });

  await clis.start(id, await commandOf(id, "signOut"));
  await finished();
  expect((await clis.info(id)).signedIn).toBeFalse();
});

test("updates only while no thread runs, and holds new ones back meanwhile", async () => {
  await fakeProgram(join(folder, ".local", "bin"), "claude", "claude", "account");
  const update = await commandOf("claude", "update");
  // Any account of the provider starts the same program.
  const release = useCli({ provider: "claude", account: "work" });
  await expect(clis.start("claude", update)).rejects.toThrow("Stop the running threads");
  release();

  const hold = process.env.FAKE_CLI_VERSION + ".hold";
  await writeFile(hold, "");
  await clis.start("claude", update);
  await until((run) => run.output.includes("100%"));
  expect(() => useCli({ provider: "claude" })).toThrow("Claude Code is being updated");
  await expect(accounts.launch({ provider: "claude" })).rejects.toThrow("being updated");
  useCli({ provider: "codex" })();
  await rm(hold);
  expect((await finished()).output).toStartWith("Downloading 100%\n");
  expect(await readFile(process.env.FAKE_CLI_VERSION!, "utf8")).toContain("2.0.0");
  useCli({ provider: "claude" })();
  const info = await clis.info("claude");
  expect(info.version).toBe("2.0.0");
  expect(info.latest).toBeUndefined();
});

test("a stopped command ends its process", async () => {
  await fakeProgram(join(folder, ".local", "bin"), "claude", "claude", "account");
  await clis.start("claude", await commandOf("claude", "signIn"));
  await until((run) => run.output.endsWith("> "));
  clis.stop();
  expect(await finished()).toMatchObject({ status: "failed", problem: "Stopped." });
});

test("background maintenance skips unmanaged programs and waits for idle agents", async () => {
  await fakeProgram(join(folder, ".local", "bin"), "claude", "claude", "account");
  await clis.maintain();
  expect(await clis.watch(0)).toBeNull();
  await clis.start("codex", await commandOf("codex", "install"));
  expect((await finished()).status).toBe("done");
  const release = useCli({ provider: "claude" });
  try {
    await clis.maintain();
    expect(changed).toEqual(["codex"]);
  } finally {
    release();
  }
  expect((await clis.info("codex")).actions.some((action) => action.kind === "reinstall")).toBe(true);
  await clis.maintain();
  expect(changed).toEqual(["codex", "codex"]);
  expect((await clis.info("codex")).version).toBe("2.0.0");
});

test("turning off provider update checks keeps local health information without checking releases", async () => {
  await fakeProgram(join(folder, ".local", "bin"), "claude", "claude", "account");
  await clis.close();
  let enabled = false;
  clis = cliTools({ accounts, source: source.redirect, changed: () => {}, updateChecks: () => enabled });
  const local = await clis.info("claude");
  expect(local.version).toBeDefined();
  expect(local.latest).toBeUndefined();
  expect(source.asked).toHaveLength(0);
  enabled = true;
  await clis.info("claude");
  expect(source.asked.length).toBeGreaterThan(0);
  enabled = false;
  expect((await clis.info("claude")).latest).toBeUndefined();
});

test("manual refresh invalidates the release cache and shared accounts reuse the new result", async () => {
  await fakeProgram(join(folder, ".local", "bin"), "claude", "claude", "account");
  const count = () =>
    source.asked.filter((url) => url.includes("claude") && url.endsWith("/latest")).length;
  await clis.info("claude");
  await clis.info("claude");
  expect(count()).toBe(1);
  await clis.refresh();
  await clis.info("claude");
  expect(count()).toBe(2);
});

test("reads progress bars, colors and versions", () => {
  expect(plainOutput("\x1b[32m10%\r50%\r100%\x1b[0m\r\nDone\r")).toBe("100%\nDone");
  expect(isNewer("1.9.0", "1.10.0")).toBeTrue();
  expect(isNewer("2.0.0", "2.0.0-beta.1")).toBeFalse();
});

async function startInstaller() {
  const entries = await accounts.save(
    { ...firstAccount("acp"), id: undefined, name: "Parrot", enabled: true },
    "parrot",
  );
  const { id } = entries.find((entry) => entry.registry === "parrot")!;
  const aborted = Promise.withResolvers<void>();
  const cleanup = Promise.withResolvers<void>();
  await clis.close();
  clis = cliTools({
    accounts,
    changed: (provider) => void changed.push(provider),
    registry: {
      installed: () => undefined,
      find: async (id) => ({
        id,
        name: "Parrot",
        description: "",
        version: "1.0.0",
        download: { type: "npm", name: "parrot", version: "1.0.0", args: [], env: {} },
      }),
      install: async (_, signal, print) => {
        signal.addEventListener("abort", () => aborted.resolve(), { once: true });
        print?.("Installing");
        await cleanup.promise;
      },
    },
  });
  await clis.start(id, await commandOf(id, "install"));
  const { version } = await until((run) => run.output === "Installing");
  return { version, aborted, cleanup };
}

test("closing the CLI tools waits for installer cleanup and wakes watchers", async () => {
  const { version, aborted, cleanup } = await startInstaller();
  const watcher = clis.watch(version);
  const closing = clis.close();
  let settled = false;
  const done = closing.then(() => {
    settled = true;
  });
  try {
    await aborted.promise;
    expect((await watcher)!.version).toBeGreaterThan(version);
    expect(clis.close()).toBe(closing);
    expect(settled).toBeFalse();
  } finally {
    cleanup.resolve();
  }
  await done;
  expect((await clis.watch(0))?.status).toBe("failed");
  expect(changed).toEqual([]);
});

test("stopping an injected installer waits for its cleanup and wakes all watchers", async () => {
  const { version, aborted, cleanup } = await startInstaller();
  const watchers = [clis.watch(version), clis.watch(version)];
  clis.stop();
  await aborted.promise;
  expect((await clis.watch(0))?.status).toBe("running");
  expect(changed).toEqual([]);
  cleanup.resolve();
  for (const watcher of watchers)
    expect(await watcher).toMatchObject({ status: "failed", problem: "Stopped." });
  expect(changed).toEqual(["acp"]);
});
