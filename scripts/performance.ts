// Run with "bun scripts/performance.ts" from the repository root. These measure
// local work including Git, excluding browser rendering, network and provider time.
import { Database } from "bun:sqlite";
import { Workspace } from "@w-code/workspace";
import { lineStarts, normalize, TextBuffer } from "@w-code/editor/model";
import { openingSyntax, syntax } from "@w-code/editor/syntax";
import type { ToolStep } from "@w-code/agents";
import { agentServer, agentTool, type Caller } from "../apps/server/src/agents/agentServer";
import { commandOutputs } from "../apps/server/src/threads/commandOutput";
import { snapshot } from "../apps/server/src/threads/checkpoints";
import { history } from "../apps/server/src/threads/history";
import { updateSteps } from "../apps/web/src/chat/toolGroups";

const root = process.cwd();
const ws = new Workspace(root);
const source = "apps/server/src/index.ts";
const samples = 11;
async function measure(name: string, work: (iteration: number) => unknown) {
  const times = [];
  for (let i = 0; i <= samples; i++) {
    const start = performance.now();
    await work(i);
    if (i) times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  console.log(name, times[Math.floor(samples / 2)].toFixed(3), "ms");
}

console.log("Medians after warmup,", samples, "samples on Bun", Bun.version, process.platform);
await measure("List workspace files", () => ws.files());
await measure("Find Timeline paths", () => ws.findPaths("Timeline"));
const folders = (await ws.list("apps/web/src")).filter((entry) => entry.directory).slice(0, 32);
await measure(`Refresh ${folders.length} Explorer folders`, () =>
  Promise.all(folders.map(({ path }) => ws.explore(path))),
);
await measure("Checkpoint before a turn", async () => {
  const result = await snapshot(root, ws, new AbortController().signal);
  if (!result?.files.size) throw Error("Run in a Git checkout with readable files");
});

// Different first lines and keys exercise a cold parse with a warm runtime.
// Measure through the opening colors separately from finishing the entire file.
for (const firstScreen of [true, false]) {
  await measure(firstScreen ? "Prepare first screen" : "Prepare entire file", async (i) => {
    const path = i + "/" + source;
    const raw = "// " + i + "\n" + (await ws.read(source)).text;
    const { text } = new TextBuffer(raw, path);
    const starts = lineStarts(text);
    const preview = openingSyntax(text, path, starts);
    if (!firstScreen || !preview) syntax(text, path, starts);
  });
}
await measure("Read and recolor an unchanged tab", async () => {
  const text = normalize((await ws.read(source)).text);
  syntax(text, source, lineStarts(text));
});

const events: ToolStep[] = [];
for (let i = 0; i < 500; i++) {
  const tool = { id: String(i), name: "Read", detail: source };
  events.push({ ...tool, status: "running" }, { ...tool, status: "completed" });
}
{
  using db = new Database(":memory:");
  const journal = history(db, root, ws);
  const turn = journal.start({
    id: "thread",
    workspace: root,
    access: "read-only",
    provider: "codex",
    model: "",
    prompt: "",
  });
  const output = "line of command output\n".repeat(100);
  for (const step of events) {
    const value = step.status === "running" ? step : { ...step, output };
    turn.append({ type: "tool", value });
  }
  turn.finish({ type: "end", value: "" }, "completed", "", []);
  await measure("Replay 1,000 tool events from SQLite", async () => {
    const response = new Response(journal.follow("thread", turn.id));
    if (!(await response.bytes()).length) throw Error("Missing replay");
  });
  journal.close();
}
await measure("Apply 1,000 tool updates in 50-event bursts", () => {
  let steps: ToolStep[] = [];
  for (let i = 0; i < events.length; i += 50) {
    const batch = new Map<string, ToolStep>();
    for (const step of events.slice(i, i + 50)) batch.set(step.id, step);
    steps = updateSteps(steps, batch);
  }
  if (steps.length !== 500 || steps.some((s) => s.status !== "completed")) throw Error("Lost updates");
});
// Exercise the real validation, routing and response stream, without a provider.
const server = agentServer();
for (let i = 0; i < 60; i++) {
  server.register(
    agentTool({
      name: "tool_" + i,
      description: "",
      fields: {},
      effect: "read",
      offered: (caller) => !caller.delegate,
      run: async () => "ok",
    }),
  );
}
const caller = { delegate: false, signal: new AbortController().signal } as Caller;
const body = JSON.stringify({ id: 1, method: "tools/call", params: { name: "tool_59" } });
await measure("Dispatch 100 local MCP calls", async () => {
  for (let i = 0; i < 100; i++) {
    const request = new Request("http://localhost/mcp", { method: "POST", body });
    const result = await (await server.fetch(request, caller)).text();
    if (!result.includes('"text":"ok"')) throw Error("Tool call failed");
  }
});
const lines = Array.from({ length: 20_000 }, (_, i) => "building project file " + i + "\n");
await measure("Collect 20,000 command output lines", () => {
  const outputs = commandOutputs();
  for (const value of lines) outputs.write("thread", { type: "output", step: "s", value });
  const result = outputs.end("thread", "s");
  if (!result?.cut || !result.value.endsWith(lines.at(-1)!)) throw Error("Lost command output");
});
