import type { AgentProcess, Background, BackgroundCommand } from "@w-code/agents";
import { accountId, type AccountRef } from "@w-code/agents/accounts";
import { wouldEndCommands, type LeftCommands } from "@w-code/contracts/background";
import type { Job, Thread } from "@w-code/contracts";
import type { AgentApp } from "./agentApp";
import { agentTool } from "./agentServer";

export type Settings = Pick<
  Job,
  | "id"
  | "provider"
  | "account"
  | "model"
  | "effort"
  | "speed"
  | "ultracode"
  | "access"
  | "folders"
  | "sessionId"
>;
/** The process of an agent, from its first turn until it is gone. */
export type Kept = {
  settings: Settings;
  root: string;
  folders?: string[];
  account: AccountRef;
  app?: ReturnType<AgentApp["join"]>;
  process?: AgentProcess;
  commands: BackgroundCommand[];
  /** The commands the turn waits for, and whether only the user can end them. */
  awaited: Map<string, boolean>;
  /** What the agent wants a turn for, until one takes it. */
  news?: string;
};
type Deps = {
  /** Starts the turn the agent wants because of `news`. */
  wake: (settings: Settings, news: string) => Promise<unknown>;
  busy: (thread: string) => boolean;
  /** Whether the thread was put away while its turn ran. */
  dropped: (thread: string) => boolean;
  changed: () => void;
  /** Keeps the CLI of an account from being updated. Returns how to let go of it. */
  use: (account: AccountRef) => () => void;
};

const same = (kept: Kept, job: Job, root: string) => {
  const key = (settings: Settings, root: string) => {
    const { model, effort, speed, ultracode, access, folders, ...account } = settings;
    const choices = [model || "", effort || "", speed || "", !!ultracode, access, folders ?? []];
    return JSON.stringify([accountId(account), ...choices, root]);
  };
  const { sessionId } = kept.settings;
  return (
    !job.fresh &&
    !job.forkSession &&
    !job.resumeSessionAt &&
    (!job.sessionId || !sessionId || job.sessionId === sessionId) &&
    key(kept.settings, kept.root) === key(job, root)
  );
};

/** A settled or archived thread has no message box that would show its commands, so they end. */
export const isPutAway = (thread?: Pick<Thread, "settled" | "archivedAt">) =>
  !!thread && (thread.settled || !!thread.archivedAt);

/** The processes of agents that outlive their turn, because commands of theirs still run. */
export function leftCommands(deps: Deps) {
  const all = new Map<string, Kept>();
  function close(thread: string) {
    const process = all.get(thread)?.process;
    process?.close();
    return !!process;
  }
  function wake(kept: Kept) {
    const { id } = kept.settings;
    // The end of the turn that runs brings this back.
    if (kept.news === undefined || deps.busy(id)) return;
    deps.wake(kept.settings, kept.news).catch((error) => {
      // A message of the user came first, and its turn takes the news.
      if (deps.busy(id) || all.get(id) !== kept) return;
      console.error("Could not wake an agent after its command ended.", error);
      close(id);
    });
  }
  return {
    /**
     * The process that `job` goes on in, if there is one. A job that cannot go on in it is refused
     * while commands run.
     */
    take(job: Job, root: string) {
      const kept = all.get(job.id);
      if (!kept?.process) return;
      if (same(kept, job, root)) {
        kept.news = undefined;
        return kept;
      }
      if (kept.commands.length) throw Error(wouldEndCommands);
      all.delete(job.id);
      kept.process.close();
    },
    /** Lets the process of a first turn outlive it. */
    keep(job: Job, root: string) {
      const { id, provider, account, folders, model, effort, speed, ultracode, access, sessionId } = job;
      const kept: Kept = {
        settings: { id, provider, account, model, effort, speed, ultracode, access, folders, sessionId },
        ...{ root, folders, account: { provider, account }, commands: [], awaited: new Map() },
      };
      let release: (() => void) | undefined;
      const background: Background = {
        opened(process) {
          release = deps.use(kept.account);
          kept.process = process;
          all.set(id, kept);
        },
        changed(commands) {
          kept.commands = commands;
          deps.changed();
        },
        awaits: (command) => kept.awaited.has(command),
        rests() {
          if (deps.dropped(id)) setTimeout(() => kept.process?.close());
        },
        woke(news) {
          kept.news = news;
          wake(kept);
        },
        ended() {
          if (all.get(id) === kept) all.delete(id);
          kept.process = undefined;
          kept.commands = [];
          kept.app?.end();
          release?.();
          deps.changed();
        },
      };
      return { kept, background };
    },
    /** Called when any turn of the thread is over and it can take the next. */
    over(thread: string) {
      const kept = all.get(thread);
      if (kept) wake(kept);
    },
    close,
    closeAll() {
      for (const thread of [...all.keys()]) close(thread);
    },
    /** The kept processes, for whoever asks what is in use. */
    kept: () => [...all.values()].filter((kept) => kept.commands.length > 0),
    list: (): LeftCommands[] =>
      [...all].flatMap(([thread, { commands, awaited }]) =>
        commands.length
          ? {
              thread,
              commands: commands.map((command) => ({
                ...command,
                ...(awaited.has(command.id) ? { waiting: true } : {}),
                ...(awaited.get(command.id) ? { needsUser: true } : {}),
              })),
            }
          : [],
      ),
    stop(thread: string, command: string) {
      const kept = all.get(thread);
      if (!kept?.commands.some((item) => item.id === command)) return false;
      kept.process!.stop(command);
      return true;
    },
    output: async (thread: string, command: string) =>
      (await all.get(thread)?.process?.output(command)) ?? "",
    /** Sets whether the running turn waits for `ids`. */
    await(thread: string, ids: string[], waiting: boolean, needsUser: boolean) {
      const kept = all.get(thread);
      const known = new Set(kept?.commands.map((command) => command.id));
      const matched = ids.filter((id) => known.has(id));
      for (const id of matched)
        if (waiting) kept!.awaited.set(id, needsUser);
        else kept!.awaited.delete(id);
      deps.changed();
      return { matched, unmatched: ids.filter((id) => !known.has(id)) };
    },
  };
}

// The tool and its rules follow background_wait of T3 Code's orchestrator toolkit. See licenses/t3code.txt.
/** Lets an agent keep its turn open for commands it left running. */
export const waitTool = (left: ReturnType<typeof leftCommands>) =>
  agentTool({
    name: "background_wait",
    description:
      "Say that your turn waits for commands you run in the background, such as a build, a test run or a sign-in. Call it with their IDs, then end your message: the thread stays at work, and you go on when one ends. Do not call it for a dev server or anything else that is meant to keep running. Those stay when your turn ends, and the user sees them and can stop them. waiting: false takes it back.",
    effect: "read",
    always: true,
    offered: ({ provider }) => provider === "claude" || provider === "codex",
    fields: {
      ids: {
        type: "array",
        items: { type: "string" },
        maxItems: 20,
        description:
          "The IDs the commands got when they went to the background. In Codex, their session_id.",
      },
      waiting: { type: "boolean", description: "Whether to wait. True unless you say otherwise." },
      needs_user: {
        type: "boolean",
        description: "Only the user can end it, such as a sign-in in the browser.",
      },
    },
    required: ["ids"],
    check({ ids }) {
      if (!ids.length) throw Error("Give the ID of a command.");
    },
    run: async ({ ids, waiting = true, needs_user = false }, caller) =>
      left.await(caller.thread, ids, waiting, needs_user),
  });
