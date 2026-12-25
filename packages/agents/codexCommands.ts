import type { CodexItem } from "./activity";
import type { BackgroundCommand } from "./provider";

export type CommandItem = CodexItem & {
  processId?: string | null;
  source?: string;
  commandActions?: { command?: string }[];
};
export type CodexCommand = {
  thread: string;
  turn: string;
  item: CommandItem;
  started: number;
  output: string;
  /** Whether Codex went on while it ran. */
  left?: true;
  stopped?: true;
  /** Whether its step was closed with the turn that left it. */
  closed?: true;
};
type Where = { threadId?: string; turnId?: string };

const OUTPUT = 16000;
const lineOf = ({ command = "", commandActions = [] }: CommandItem) =>
  // Codex puts the call of the shell around `command`.
  (commandActions.length === 1 && commandActions[0].command) || command;

/** What Codex reads when a command ended, in the words of T3 Code's CodexAdapter.ts. */
export function endOf(item: CommandItem) {
  const command = Array.from(lineOf(item));
  const line = command.slice(0, 200).join("") + (command.length > 200 ? "..." : "");
  const exit = item.exitCode == null ? "" : ` (exit ${item.exitCode})`;
  const title = `Background command completed${exit}: ${line}`;
  const output = Array.from((item.aggregatedOutput ?? "").trimEnd());
  const tail = (output.length > 1000 ? "..." : "") + output.slice(-1000).join("");
  return { title, text: tail ? `${title}\n\nOutput tail:\n${tail}` : title };
}

/** Follows the commands of Codex, by the items of codex-cli 0.179.0. */
export function codexCommands() {
  // By the ID that Codex gives the model, which is also the one it stops them by.
  const all = new Map<string, CodexCommand>();
  const left = () => [...all].filter(([, command]) => command.left);
  /** Marks what still runs as left behind. True when that is news. */
  const leave = (thread: string) => {
    const found = [...all.values()].filter((command) => command.thread === thread && !command.left);
    for (const command of found) command.left = true;
    return found.length > 0;
  };
  const isCommand = (item: CommandItem) =>
    item.type === "commandExecution" && !!item.processId && item.source !== "unifiedExecInteraction";
  return {
    /** Reads the start of an item. True when `running` changed. */
    started({ threadId = "", turnId = "" }: Where, item: CommandItem) {
      // Codex says or calls something else only once it no longer waits for a command.
      if (item.type !== "commandExecution") return leave(threadId);
      if (isCommand(item))
        all.set(item.processId!, {
          ...{ thread: threadId, turn: turnId, item },
          ...{ started: Date.now(), output: "" },
        });
      return false;
    },
    wrote(item: string | undefined, text = "") {
      for (const command of all.values())
        if (command.item.id === item) command.output = (command.output + text).slice(-OUTPUT);
    },
    leave,
    /** Forgets a command that ended, and returns it. */
    take(id: string | null | undefined, item?: CommandItem) {
      const command = id ? all.get(id) : undefined;
      if (!command || (item && !isCommand(item))) return;
      all.delete(id!);
      return command;
    },
    get: (id: string) => all.get(id),
    ids: (thread: string) => [...all].flatMap(([id, item]) => (item.thread === thread ? id : [])),
    left,
    clear: () => all.clear(),
    running: () =>
      left().map(([id, { item, started }]): BackgroundCommand => {
        const command = lineOf(item);
        return { id, started, ...(item.id ? { step: item.id } : {}), ...(command ? { command } : {}) };
      }),
  };
}
