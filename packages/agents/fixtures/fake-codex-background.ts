// A stand-in for `codex app-server` that leaves real processes running. The frames are those of
// codex-cli 0.179.0. Each line of a message is one step:
//   RUN {"id","until"}    starts a command that ends once the file `until` exists, and goes on
//   BLOCK {"id","until"}  waits for the same command until it ends or a message arrives
//   LOSE {"id","until"}   starts one whose end is never reported
//   FAIL text             ends the turn with an error
//   anything else         is answered
type Json = Record<string, unknown>;
type Spec = { id: string; until: string; description?: string };
type Terminal = Spec & { child: Bun.Subprocess; item: Json; turn: string; lost: boolean };

const out = (value: object) => process.stdout.write(JSON.stringify(value) + "\n");
const threadId = "thread-1";
const notify = (method: string, params: Json) => out({ method, params: { threadId, ...params } });
const terminals = new Map<string, Terminal>();
const inbox: string[] = [];
let turns = 0;
let turn = "";
let bell = Promise.withResolvers<void>();
const ring = () => {
  bell.resolve();
  bell = Promise.withResolvers<void>();
};

/** Resolves once the command has written its first line, which holds its process ID. */
async function start(spec: Spec, lost = false) {
  // The command is a child of its shell, as it is under Codex.
  const body = `console.log("pid " + process.pid); while (!(await Bun.file(${JSON.stringify(spec.until)}).exists())) await Bun.sleep(20); console.log("finished")`;
  const shell = `await Bun.spawn([process.execPath, "-e", ${JSON.stringify(body)}], { stdout: "inherit", stderr: "inherit" }).exited`;
  const child = Bun.spawn([process.execPath, "-e", shell], { stdout: "pipe", stderr: "ignore" });
  const command = "bun run " + spec.id;
  const item = {
    ...{ type: "commandExecution", id: "step-" + spec.id, processId: spec.id },
    ...{ source: "unifiedExecStartup", status: "inProgress" },
    ...{ command: `powershell.exe -Command "${command}"`, commandActions: [{ command }] },
  };
  const terminal = { ...spec, child, item, turn, lost };
  terminals.set(spec.id, terminal);
  notify("item/started", { turnId: turn, item });
  const spoke = Promise.withResolvers<void>();
  void (async () => {
    let output = "";
    const decoder = new TextDecoder();
    for await (const chunk of child.stdout) {
      const delta = decoder.decode(chunk);
      output += delta;
      notify("item/commandExecution/outputDelta", { turnId: terminal.turn, itemId: item.id, delta });
      spoke.resolve();
    }
    const exitCode = await child.exited;
    terminals.delete(spec.id);
    const status = exitCode ? "failed" : "completed";
    if (!lost)
      notify("item/completed", {
        turnId: terminal.turn,
        item: { ...item, status, exitCode, aggregatedOutput: output },
      });
    ring();
  })();
  await spoke.promise;
}
async function kill({ child }: Terminal) {
  if (process.platform === "win32")
    Bun.spawnSync(["taskkill.exe", "/PID", String(child.pid), "/T", "/F"]);
  else child.kill();
  await child.exited;
}

let spoken = 0;
function say(text: string) {
  const item = { type: "agentMessage", id: "message-" + ++spoken, text };
  notify("item/started", { turnId: turn, item: { ...item, text: "" } });
  notify("item/completed", { turnId: turn, item });
}
async function step(line: string) {
  const [, word, rest] = /^(RUN|BLOCK|LOSE|FAIL) (.*)$/.exec(line) ?? [];
  if (word === "FAIL") return { message: rest };
  if (!word) return say("Answer to " + line);
  const spec: Spec = JSON.parse(rest);
  await start(spec, word === "LOSE");
  if (word === "BLOCK") while (terminals.has(spec.id) && !inbox.length) await bell.promise;
  // A shell that is gone while its end stays unsaid.
  if (word === "LOSE") while (terminals.has(spec.id)) await bell.promise;
}
async function play(texts: string[]) {
  let error: { message: string } | undefined;
  for (const text of texts)
    for (const line of text.startsWith("Background command") ? [text] : text.split("\n"))
      error ??= (await step(line)) ?? undefined;
  for (const text of inbox.splice(0)) say("Answer to " + text);
  const ended = { id: turn, status: error ? "failed" : "completed", error: error ?? null };
  turn = "";
  notify("turn/completed", { turn: ended });
}

const methods: Record<string, (params: any) => unknown> = {
  initialize: () => ({}),
  "config/read": () => ({ config: {}, layers: [] }),
  "thread/start": () => ({ thread: { id: threadId } }),
  "turn/start": ({ input }) => {
    turn = "turn-" + ++turns;
    notify("turn/started", { turn: { id: turn, status: "inProgress" } });
    // After the answer to this request.
    setTimeout(
      play,
      0,
      input.map((part: { text: string }) => part.text),
    );
    return { turn: { id: turn } };
  },
  "turn/steer": ({ input }) => {
    inbox.push(input[0].text);
    ring();
    return { turnId: turn };
  },
  "turn/interrupt": () => ({}),
  "thread/backgroundTerminals/list": () => ({
    data: [...terminals.keys()].map((processId) => ({ processId })),
    nextCursor: null,
  }),
  "thread/backgroundTerminals/terminate": async ({ processId }) => {
    const terminal = terminals.get(processId);
    if (terminal) await kill(terminal);
    return { terminated: !!terminal };
  },
};
for await (const line of console) {
  if (!line) continue;
  const { id, method, params } = JSON.parse(line);
  if (id === undefined || !method) continue;
  const handle = methods[method];
  if (handle) void Promise.resolve(handle(params)).then((result) => out({ id, result }));
  else out({ id, error: { code: -32601, message: "Unknown method " + method } });
}
// Codex takes its commands along at the end of its input.
await Promise.all([...terminals.values()].map(kill));
process.exit(0);
