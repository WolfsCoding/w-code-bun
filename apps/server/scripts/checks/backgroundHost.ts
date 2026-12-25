// A host in a temporary folder that runs an installed CLI on commands it leaves in the background.
import { join } from "node:path";
import { rm } from "node:fs/promises";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { startHost } from "../../src";
import { runAgentWith, type Launch, type Provider } from "@w-code/agents";
import type { AgentEvents, WireEvent } from "@w-code/contracts";
import { repoPath } from "@w-code/testing/repo";

const alive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

export async function backgroundHost(
  { provider, model }: { provider: Provider; model: string },
  launchIn: (profile: string) => Promise<Launch>,
) {
  const project = await fixture();
  const { profile, root } = project;
  const file = (id: string) => join(profile, id);
  const script = file("command.ts");
  await Bun.write(
    script,
    `console.log("pid " + process.pid);
await Bun.write(process.argv[2] + ".started", "");
while (!(await Bun.file(process.argv[2]).exists())) await Bun.sleep(30);
console.log("finished");`,
  );
  const launch = await launchIn(profile);
  const host = startHost({
    ...project,
    assets: repoPath("examples/frontend"),
    run: (input, emit) => runAgentWith(input, emit, launch),
  });

  const post = (name: string, args: unknown) =>
    fetch(host.origin + "/api/" + name, {
      method: "POST",
      headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
      body: JSON.stringify(args),
    });
  async function api<T>(name: string, ...args: unknown[]): Promise<T> {
    const response = await post(name, args);
    if (!response.ok) throw Error(await response.text());
    return response.json() as Promise<T>;
  }
  async function read(answer: Promise<Response>) {
    const text = await (await answer).text();
    const events = text
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as WireEvent);
    return {
      text: events.flatMap((event) => (event.type === "text" ? event.value : [])).join(""),
      steps: events.flatMap((event) => (event.type === "tool" ? event.value : [])),
      last: events.at(-1)!,
    };
  }
  async function until(done: (events: AgentEvents) => boolean) {
    for (let seen = -1; ;) {
      const events = await api<AgentEvents>("agentEvents", seen);
      if (done(events)) return events;
      seen = events.version;
    }
  }
  const left = ({ commands }: AgentEvents, thread: string) =>
    commands.find((item) => item.thread === thread)?.commands ?? [];
  const run = (id: string, prompt: string) =>
    read(
      post("run", {
        ...{ workspace: root, id, provider, access: "full-access", model },
        ...{ prompt, userText: prompt },
      }),
    );
  /** The ID and the process of the only command a thread has. */
  async function commandOf(thread: string) {
    const [{ id }] = left(await api("agentEvents", -1), thread);
    for (;;) {
      const pid = Number(/pid (\d+)/.exec(await api("leftOutput", thread, id))?.[1]);
      if (!pid) continue;
      assert.ok(alive(pid));
      return { id, pid };
    }
  }

  /** Each part has a thread of its own, so they run side by side. */
  const parts = (ended: RegExp): Record<string, () => Promise<void>> => ({
    async "a command outlives its turn and its end wakes the agent"() {
      const first = await run("wakes", "RUN build");
      assert.equal(first.text, "Started");
      assert.equal(first.steps.at(-1)?.status, "completed");
      const { pid } = await commandOf("wakes");
      assert.match((await run("wakes", "And now?")).text, /Answer to And now\?/);
      assert.ok(alive(pid));
      await Bun.write(file("build"), "");
      const { turns } = await until(({ turns }) => turns.some((turn) => turn.thread === "wakes"));
      const turn = turns.find((turn) => turn.thread === "wakes")!;
      assert.match(turn.userText, ended);
      const woken = await read(post("follow", { workspace: root, id: "wakes", turnId: turn.id }));
      assert.equal(woken.text, "Woken");
      assert.equal(woken.last.type, "end");
      await until((events) => !left(events, "wakes").length);
    },
    async "a turn waits for a command it marked"() {
      const over = run("waits", "AWAIT login");
      await until((events) => !!left(events, "waits")[0]?.waiting);
      await Bun.write(file("login"), "");
      const { text, last } = await over;
      assert.match(text, /Started[^]*Woken/);
      assert.equal(last.type, "end");
    },
    async "a message moves the command that holds it up"() {
      const over = run("moves", "BLOCK stuck");
      while (!(await Bun.file(file("stuck") + ".started").exists())) await Bun.sleep(20);
      while (!(await api<boolean>("steer", "moves", { text: "Hurry", prompt: "Hurry" })))
        await Bun.sleep(100);
      assert.match((await over).text, /Hurry/);
      const { id, pid } = await commandOf("moves");
      await api("stopCommand", "moves", id);
      await until((events) => !left(events, "moves").length);
      // Claude Code reports the end of a command just before it kills it.
      for (let i = 0; i < 100 && alive(pid); i++) await Bun.sleep(20);
      assert.equal(alive(pid), false);
    },
    async "stopping the thread ends its command"() {
      await run("stops", "RUN serve");
      const { pid } = await commandOf("stops");
      await api("cancel", "stops");
      assert.equal(alive(pid), false);
    },
  });

  return {
    /** The command that prints its process ID and ends once `file(id)` exists. */
    command: (id: string) =>
      [process.execPath, script, file(id)].map((path) => path.replaceAll("\\", "/")),
    /** Runs every part. `ended` is what the agent hears of a command. */
    async check(ended: RegExp) {
      let failed = false;
      const timeout = setTimeout(() => {
        console.error("Timed out.");
        void host.close().then(() => process.exit(1));
      }, 55_000);
      try {
        await api("init");
        const last = run("closes", "RUN last");
        await Promise.all(
          Object.entries(parts(ended)).map(([name, part]) =>
            part().then(
              () => console.log("ok   " + name),
              (error) => {
                failed = true;
                console.log("FAIL " + name, error);
              },
            ),
          ),
        );
        await last;
        const { pid } = await commandOf("closes");
        await host.close();
        assert.equal(alive(pid), false);
        console.log("ok   closing the host ends every command");
      } finally {
        clearTimeout(timeout);
        await host.close();
        await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(
          () => {},
        );
      }
      return !failed;
    },
  };
}
