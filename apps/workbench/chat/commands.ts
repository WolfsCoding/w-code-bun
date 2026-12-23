import type { AgentCommand } from "../../../packages/agents";
import type { Thread } from "../../../packages/protocol";

/** Whether the agent reads this message as a command: a name after "/", and what follows it. */
export const isCommand = (text: string) => /^\s*\/[\w:.-]+(\s|$)/.test(text);
export const isClear = (text: string) => text.trim().toLowerCase() === "/clear";

/** Why the thread cannot run a command yet. Nothing when it can. */
export function commandBlock(thread: Pick<Thread, "messages" | "sessionId" | "fresh">) {
  if (thread.sessionId || thread.fresh || !thread.messages.length) return;
  // The conversation goes along in front of the next message, where it would hide the command.
  return "Send a message first. The agent has not read this thread's earlier messages yet.";
}

const own = [
  ["model", "Switch response model"],
  ["attach", "Attach files, folders or secrets"],
  ["actions", "Browse thread actions"],
  ["permissions", "Choose permissions"],
  ["fork", "Fork thread with context"],
  ["side", "Ask in a side chat, next to this thread"],
  ["clear", "Start a fresh session in this thread"],
].map(([name, hint]) => ({ name, hint }));

export type Suggestion = {
  name: string;
  path?: string;
  hint?: string;
  directory?: boolean;
  /** The agent runs it, so it is sent as text. */
  agent?: true;
  /** A heading for what a mention offers, and the text it puts into the message. */
  group?: string;
  mention?: string;
};
const without = <T extends Suggestion>(list: T[], known: Suggestion[]) =>
  list.filter((item) => !known.some(({ name }) => name === item.name));

/**
 * What to offer for the word being typed. `items` holds the files for "@", and otherwise the
 * project's skills, which carry a path. The agent runs a command only at the start of a message.
 */
export function suggestionsFor(
  token: string,
  items: Suggestion[],
  agent: AgentCommand[],
  { atStart, skillsWithCommands }: { atStart: boolean; skillsWithCommands: boolean },
) {
  const query = token.slice(1).toLowerCase();
  const native = [...new Map(agent.map((command) => [command.name, command])).values()].map(
    ({ name, description, hint, skill }) => ({
      name,
      hint: [hint, description].filter(Boolean).join(" · "),
      agent: true as const,
      skill,
    }),
  );
  let list: Suggestion[] = items;
  if (token[0] === "$")
    list = [
      ...items,
      ...without(
        native.filter((item) => item.skill),
        items,
      ),
    ];
  if (token[0] === "/")
    list = atStart
      ? [
          ...own,
          ...without(native, own).filter((item) => !item.skill || skillsWithCommands),
          ...without(items, native),
        ]
      : [...own.filter(({ name }) => name !== "clear"), ...items];
  return list.filter((item) => item.name.toLowerCase().includes(query)).slice(0, 60);
}
