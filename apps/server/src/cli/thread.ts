// The commands, their options and exit codes follow T3 Code's `t3 thread`. See NOTICE.md.
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { ParseArgsConfig } from "node:util";
import { Effect } from "effect";
import { CliError, waitFor } from "./lifecycle";
import { HostControl } from "@w-code/remote/control";

export const threadHelp = `
  w-code thread start <project> <message>|-
                                   Start a thread and print its id. A project is its id or a
                                   path inside it, such as . and - reads the message from stdin
  w-code thread send <id> <message>|-
                                   Send a message, or answer the question the thread waits with
  w-code thread show <id>          Show its state and latest messages
  w-code thread list               List a project's threads, the latest first
  w-code thread settle|unsettle <id>
                                   Put it away as done, or back in the list
  w-code thread configure <id>     Show who works on it, or change that`;
export const threadOptionsHelp = `  --wait                           thread start, send: wait for the reply and print it. Exits
                                   with 1 when the run fails and with 2 when it asks something
  --provider <id> --model <id> --effort <level>
                                   thread start, configure: who works on the thread
  --title <text>, --worktree <branch>
                                   thread start: name it, or work in a new worktree from a branch
  --project <project>              thread list: another one than that of this folder
  --messages <number>              thread show: how many. 10 at first`;

export const threadOptions = {
  title: { type: "string" },
  provider: { type: "string" },
  model: { type: "string" },
  effort: { type: "string" },
  worktree: { type: "string" },
  project: { type: "string" },
  messages: { type: "string" },
  wait: { type: "boolean" },
} as const satisfies ParseArgsConfig["options"];
type Values = {
  [K in keyof typeof threadOptions]?: (typeof threadOptions)[K]["type"] extends "string"
    ? string
    : boolean;
} & { json?: boolean };

const say = (text: string) => console.log(text);
/** A path is given from this folder. Anything else is taken as an id. */
const placeOf = (project: string) => (existsSync(project) ? resolve(project) : project);

export function threadCommand(profile: string, args: string[], values: Values) {
  return Effect.runPromise(threadEffect(args, values).pipe(Effect.provide(HostControl.layer(profile))));
}
export const threadEffect = Effect.fn("Cli.thread")(function* (
  [name, ...rest]: string[],
  values: Values,
) {
  const control = yield* HostControl;
  const print = (value: unknown, text: string) => say(values.json ? JSON.stringify(value) : text);
  const { provider, model, effort } = values;
  const wanted = { provider, model, effort };
  const id = Effect.gen(function* () {
    if (!rest[0])
      return yield* Effect.fail(
        new CliError({ message: "Name a thread by its id. List them with: w-code thread list" }),
      );
    return rest[0];
  });
  const message = Effect.gen(function* () {
    const [, given = "", ...more] = rest;
    if (more.length) return yield* Effect.fail(new CliError({ message: "Put the message in quotes." }));
    const text = given === "-" ? yield* waitFor(() => Bun.stdin.text()) : given;
    if (!text.trim())
      return yield* Effect.fail(
        new CliError({ message: "Give a message, or - to read it from stdin." }),
      );
    return text;
  });
  const reply = Effect.fn("Cli.reply")(function* (thread: string, turn: string) {
    let answer = yield* control("threadWait", thread, turn);
    while (answer.status === "working") answer = yield* control("threadWait", thread, turn);
    const { status, error } = answer;
    if (values.json) say(JSON.stringify(answer));
    else if (status === "completed") say(answer.reply ?? "");
    if (status === "completed") return;
    process.exitCode = status === "needs input" ? 2 : 1;
    if (status === "needs input") console.error("The thread waits for you: " + thread);
    else console.error(status === "stopped" ? "The run was stopped." : "The run failed: " + error);
  });

  switch (name) {
    case "start": {
      if (!rest[0])
        return yield* Effect.fail(
          new CliError({ message: "Use: w-code thread start <project> <message>" }),
        );
      const { title, worktree } = values;
      const started = yield* control("threadStart", {
        ...{ project: placeOf(rest[0]), message: yield* message, title, worktree },
        ...wanted,
      });
      if (values.wait) return yield* reply(started.thread, started.turn);
      return print(started, started.thread);
    }
    case "send": {
      const sent = yield* control("threadSend", yield* id, yield* message);
      if (values.wait) return yield* reply(sent.thread, sent.turn);
      return print(sent, sent.answered ? "Answered." : "Sent.");
    }
    case "show": {
      const count = Number(values.messages ?? 10);
      if (!Number.isSafeInteger(count) || count < 0)
        return yield* Effect.fail(new CliError({ message: "--messages takes a whole number." }));
      const thread = yield* control("threadShow", yield* id, count);
      const facts = [thread.id, thread.status, setup(thread)].join("  ");
      return print(
        thread,
        [
          thread.title,
          facts,
          ...(thread.worktree ? [thread.worktree] : []),
          ...(thread.error ? ["Error: " + thread.error] : []),
          ...thread.messages.map(
            ({ role, text, from }) => `\n[${role}${from ? " from " + from : ""}]\n${text}`,
          ),
        ].join("\n"),
      );
    }
    case "list": {
      const threads = yield* control("threadList", placeOf(values.project ?? "."));
      if (values.json) return say(JSON.stringify(threads));
      for (const { id, status, title } of threads) say(`${id}  ${status.padEnd(11)}  ${title}`);
      return;
    }
    case "settle":
    case "unsettle": {
      const saved = yield* control("threadSettle", yield* id, name === "settle");
      return print(saved, saved.settled ? "Settled." : "Back in the list.");
    }
    case "configure": {
      const saved = yield* control("threadConfigure", yield* id, wanted);
      return print(saved, setup(saved));
    }
    default:
      return yield* Effect.fail(
        new CliError({ message: "Use: w-code thread start|send|show|list|settle|unsettle|configure" }),
      );
  }
});
const setup = ({ provider, model, effort }: { provider: string; model: string; effort?: string }) =>
  [provider + (model && "/" + model), effort && "effort=" + effort].filter(Boolean).join("  ");
