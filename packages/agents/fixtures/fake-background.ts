// A stand-in for Claude Code that leaves real processes running. The frames are those of 2.1.355.
// Each line of a message is one step:
//   RUN {"id","until",...}    starts a command in the background that ends once the file `until` exists
//   BLOCK {"id","until",...}  runs the same command and reads nothing until it ends or is moved
//   CALL tool {...}           calls a tool of W Code's own MCP server
//   ASK command               asks for permission to run a command
//   FAIL text                 ends the turn with an error
//   anything else             is answered
import { mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Spec = { id: string; until: string; description?: string; monitor?: boolean };
type Task = Spec & { step: string; away: boolean; file: string; child: Bun.Subprocess; stopped?: true };
type Message = { uuid?: string; message: { content: { text: string }[] } };

const args = process.argv.slice(2);
const files = mkdtempSync(join(tmpdir(), "fake-background-"));
process.on("exit", () => rmSync(files, { recursive: true, force: true }));
const out = (frame: object) => process.stdout.write(JSON.stringify(frame) + "\n");
const system = (subtype: string, more: object) => out({ type: "system", subtype, ...more });
const assistant = (content: object) =>
  out({ type: "assistant", uuid: crypto.randomUUID(), message: { content: [content] } });

const config = args.indexOf("--mcp-config");
type Server = { url?: string; headers?: Record<string, string> };
const server: Server | undefined =
  config < 0
    ? undefined
    : (Object.values(JSON.parse(readFileSync(args[config + 1], "utf8")).mcpServers)[0] as Server);
const resumed = args.indexOf("--resume");
const session = resumed < 0 ? "s-" + crypto.randomUUID() : args[resumed + 1];

const tasks = new Map<string, Task>();
const inbox: Message[] = [];
const notices: string[] = [];
const allowed = new Map<string, (allow: boolean) => void>();
let bell = Promise.withResolvers<void>();
const ring = () => {
  bell.resolve();
  bell = Promise.withResolvers<void>();
};

const roster = () =>
  system("background_tasks_changed", {
    tasks: [...tasks.values()]
      .filter((task) => task.away)
      .map((task) => ({ task_id: task.id, task_type: "local_bash", description: task.description })),
  });
/** Resolves once the command has written its first line, which holds its process ID. */
async function start(spec: Spec, away: boolean): Promise<Task> {
  const file = join(files, spec.id + ".output");
  const log = openSync(file, "w");
  // The command is a child of its shell, as it is under Claude's.
  const body = `console.log("pid " + process.pid); while (!(await Bun.file(${JSON.stringify(spec.until)}).exists())) await Bun.sleep(20); console.log("finished")`;
  const shell = `await Bun.spawn([process.execPath, "-e", ${JSON.stringify(body)}], { stdout: "inherit", stderr: "inherit" }).exited`;
  const child = Bun.spawn([process.execPath, "-e", shell], { stdout: log, stderr: log });
  const task: Task = { ...spec, step: "step-" + spec.id, away, file, child };
  tasks.set(spec.id, task);
  void child.exited.then(() => {
    if (!tasks.delete(spec.id)) return;
    if (task.away) {
      const summary = `Background command "${spec.description ?? spec.id}" ${task.stopped ? "stopped" : "completed (exit code 0)"}`;
      system("task_notification", {
        task_id: spec.id,
        tool_use_id: task.step,
        status: task.stopped ? "stopped" : "completed",
        output_file: file,
        summary,
      });
      roster();
      if (!task.stopped) notices.push(summary);
    }
    ring();
  });
  while (tasks.has(spec.id) && !readFileSync(file, "utf8").includes("\n")) await Bun.sleep(5);
  return task;
}
const started = (task: Task) =>
  system("task_started", {
    task_id: task.id,
    tool_use_id: task.step,
    task_type: "local_bash",
    description: task.description,
    is_backgrounded: task.away,
  });
const called = (task: Task) =>
  assistant({
    type: "tool_use",
    id: task.step,
    name: task.monitor ? "Monitor" : "Bash",
    input: {
      command: "bun run " + task.id,
      description: task.description,
      ...(task.away ? { run_in_background: true } : {}),
    },
  });
const returned = (task: Task, content: string) =>
  out({
    type: "user",
    message: { content: [{ type: "tool_result", tool_use_id: task.step, content }] },
    ...(task.away
      ? { tool_use_result: { backgroundTaskId: task.id, backgroundOutputPath: task.file } }
      : {}),
  });

function control(frame: {
  request_id: string;
  request: { subtype: string; task_id?: string; tool_use_id?: string };
}) {
  const { request, request_id } = frame;
  let response = {};
  if (request.subtype === "stop_task") {
    const task = tasks.get(request.task_id!);
    if (task) {
      task.stopped = true;
      if (process.platform === "win32")
        Bun.spawnSync(["taskkill.exe", "/PID", String(task.child.pid), "/T", "/F"]);
      else task.child.kill();
    }
  }
  if (request.subtype === "background_tasks") {
    const task = [...tasks.values()].find((task) => task.step === request.tool_use_id);
    response = { backgrounded: !!task };
    if (task) {
      task.away = true;
      roster();
      system("task_updated", { task_id: task.id, patch: { is_backgrounded: true } });
      ring();
    }
  }
  out({ type: "control_response", response: { subtype: "success", request_id, response } });
}
let closed = false;
void (async () => {
  for await (const line of console) {
    // The end of the input can arrive as an empty line.
    if (!line) continue;
    const frame = JSON.parse(line);
    if (frame.type === "control_request") control(frame);
    else if (frame.type === "control_response")
      allowed.get(frame.response.request_id)?.(frame.response.response.behavior === "allow");
    else if (frame.type === "user") {
      inbox.push(frame);
      ring();
    }
  }
  closed = true;
  ring();
})();

const text = (message: Message) =>
  message.message.content.at(-1)!.text.split("Current request:\n").at(-1)!;
const say = (text: string) => assistant({ type: "text", text });
function echo({ uuid, message }: Message) {
  if (uuid) out({ type: "user", uuid, message, isReplay: true });
}
async function step(line: string) {
  const [, word, rest] = /^(RUN|BLOCK|CALL|ASK|FAIL) (.*)$/.exec(line) ?? [];
  if (word === "FAIL") return rest;
  if (word === "RUN") {
    const task = await start(JSON.parse(rest), true);
    called(task);
    roster();
    started(task);
    returned(task, `Command running in background with ID: ${task.id}.`);
  } else if (word === "BLOCK") {
    const task = await start(JSON.parse(rest), false);
    called(task);
    started(task);
    while (tasks.has(task.id) && !task.away) await bell.promise;
    returned(task, task.away ? "Command was manually backgrounded by user." : "finished");
    for (const message of inbox.splice(0)) {
      echo(message);
      say("Answer to " + text(message));
    }
  } else if (word === "CALL") {
    const [, name, input] = /^(\S+) (.*)$/.exec(rest)!;
    const response = await fetch(server!.url!, {
      method: "POST",
      headers: { ...server!.headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        ...{ jsonrpc: "2.0", id: 1, method: "tools/call" },
        params: { name, arguments: JSON.parse(input) },
      }),
    });
    const body = await response.text();
    const data = /^data: (.*)$/m.exec(body)?.[1];
    say(data ? JSON.parse(data).result.content[0].text : `${response.status} ${body}`);
  } else if (word === "ASK") {
    const reply = Promise.withResolvers<boolean>();
    allowed.set("ask", reply.resolve);
    const request = { subtype: "can_use_tool", tool_name: "Bash", input: { command: rest } };
    out({ type: "control_request", request_id: "ask", request });
    say((await reply.promise) ? "Allowed" : "Refused");
  } else say("Answer to " + line);
}

for (;;) {
  const message = inbox.shift();
  const notice = message ? undefined : notices.splice(0).join(", ");
  if (message || notice) {
    system("init", { session_id: session });
    let failure: string | undefined;
    if (message) {
      echo(message);
      for (const line of text(message).split("\n")) failure ??= await step(line);
    } else say("Read: " + notice);
    out({
      type: "result",
      subtype: "success",
      is_error: failure !== undefined,
      ...(failure === undefined ? {} : { result: failure }),
      usage: { input_tokens: 10, output_tokens: 5 },
    });
  }
  // Claude Code waits for its commands after the end of its input too.
  else if (closed && !tasks.size) process.exit(0);
  else await bell.promise;
}
