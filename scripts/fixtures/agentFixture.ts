import type { RunInput, AgentEvent } from "../../packages/agents";
import type { ReadyServer } from "../../packages/mcp";

export type ToolAnswer = { text: string; isError: boolean };
/** Calls a tool of W Code's own server the way a CLI does. */
export async function callTool(server: ReadyServer, name: string, args: object): Promise<ToolAnswer> {
  const { transport } = server;
  if (transport.type !== "http") throw Error("Expected an HTTP server");
  const response = await fetch(transport.url, {
    method: "POST",
    headers: Object.fromEntries(transport.headers.map((header) => [header.name, header.value])),
    body: JSON.stringify({
      ...{ jsonrpc: "2.0", id: 1, method: "tools/call" },
      params: { name, arguments: args },
    }),
  });
  const line = (await response.text()).split("\n").find((item) => item.startsWith("data: "));
  if (!line) throw Error("No answer to " + name);
  const { content, isError = false } = JSON.parse(line.slice(6)).result;
  return { text: content[0].text, isError };
}

/**
 * An agent that does what its prompt says, line by line, in place of a CLI and a model:
 * `CALL <tool> <arguments as JSON>`, `SAY <text>`, `RAN <command> => <output>`, which only claims
 * to have run something, and `HOLD <name>`, which waits for `release`.
 * `$last` in a call stands for the last id the calls before it returned.
 */
export function scriptedAgent() {
  const gates = new Map<string, PromiseWithResolvers<void>>();
  const gate = (name: string) => {
    if (!gates.has(name)) gates.set(name, Promise.withResolvers());
    return gates.get(name)!;
  };
  const answers: (ToolAnswer & { tool: string })[] = [];
  const inputs: RunInput[] = [];
  async function run(input: RunInput, emit: (event: AgentEvent) => void) {
    inputs.push(input);
    const { signal } = input;
    const stopped = new Promise<never>((_, reject) =>
      signal.addEventListener("abort", () => reject(Error("Stopped")), { once: true }),
    );
    stopped.catch(() => {});
    emit({ type: "session", value: input.sessionId ?? crypto.randomUUID() });
    emit({ type: "status", value: "running" });
    let last = "";
    const task = input.prompt.split("Current request:\n").at(-1)!;
    for (const line of task.split("\n")) {
      const [, verb, rest] = /^(CALL|SAY|RAN|HOLD) (.*)$/.exec(line) ?? [];
      if (verb === "SAY") emit({ type: "text", value: rest + "\n", startsMessage: true });
      if (verb === "RAN") {
        const [detail, output] = rest.split(" => ");
        const step = { id: crypto.randomUUID(), name: "Bash", detail };
        emit({ type: "tool", value: { ...step, status: "running" } });
        emit({ type: "tool", value: { ...step, status: "completed", output } });
      }
      if (verb === "HOLD") await Promise.race([gate(rest).promise, stopped]);
      if (verb !== "CALL") continue;
      const [, tool, args = "{}"] = /^(\S+) ?(.*)$/.exec(rest)!;
      const step = {
        id: crypto.randomUUID(),
        name: `MCP tool ${tool} from w-code`,
        detail: args.replaceAll("$last", last),
      };
      emit({ type: "tool", value: { ...step, status: "running" } });
      const answer = await Promise.race([
        callTool(input.mcp!.servers[0], tool, JSON.parse(step.detail || "{}")),
        stopped,
      ]);
      answers.push({ tool, ...answer });
      const ids = [...answer.text.matchAll(/"(?:thread|task|id)": ("[^"]+")/g)];
      if (ids.length) last = ids.at(-1)![1].slice(1, -1);
      const status = answer.isError ? "failed" : "completed";
      emit({ type: "tool", value: { ...step, status, output: answer.text } });
    }
    emit({ type: "status", value: "done" });
  }
  return { run, inputs, answers, release: (name: string) => gate(name).resolve() };
}
