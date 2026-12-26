import type { AgentCommand } from "@w-code/agents";
import type { Provider, Thread } from "@w-code/contracts";
import type { PullLink } from "@w-code/pulls/model";
import { filePicks } from "../navigation/quickOpen";
import { lower } from "../palette/match";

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
  ["secret", "Add a key or password, kept out of chat"],
  ["actions", "Browse thread actions"],
  ["permissions", "Choose permissions"],
  ["fork", "Fork thread with context"],
  ["side", "Ask in a side chat, next to this thread"],
  ["btw", "Same as /side"],
  ["clear", "Start a fresh session in this thread"],
].map(([name, hint]) => ({ name, hint }));
/** These also help in the middle of a message. */
const anywhere = ["model", "attach", "secret"];
const aside = ["side", "btw"];

export type Suggestion = {
  name: string;
  path?: string;
  hint?: string;
  directory?: boolean;
  /** The agent runs it, so it is sent as text. */
  agent?: true;
  skill?: boolean;
  /** Goes into the message with this in front, not with what was typed. */
  sign?: "$";
  /** A heading for what a mention offers, and the text it puts into the message. */
  group?: string;
  mention?: string;
  /** Whose logo a model shows, and the state a pull request does. */
  provider?: Provider;
  pull?: Pick<PullLink, "draft" | "state">;
};
const without = <T extends Suggestion>(list: T[], known: Suggestion[]) =>
  list.filter((item) => !known.some(({ name }) => name === item.name));

const limit = 60;

/** How well `text` fits, after T3 Code's searchRanking.ts. Lower is better. */
function score(text: string, query: string, base: number, name: boolean) {
  const value = lower(text);
  if (value === query) return base;
  const extra = Math.min(64, Math.max(0, value.length - query.length));
  if (value.startsWith(query)) return base + 2 + extra;
  const first = value.indexOf(query);
  for (let at = first; at > 0; at = value.indexOf(query, at + 1))
    if (/[\s_/:-]/.test(value[at - 1])) return base + 4 + at * 2 + extra;
  if (first > 0) return base + 6 + first * 2 + extra;
  if (!name) return Infinity;
  // The letters in their order, such as "cmp" for "compact".
  let end = -1;
  let start = -1;
  for (const letter of query) {
    end = value.indexOf(letter, end + 1);
    if (end < 0) return Infinity;
    if (start < 0) start = end;
  }
  return base + 100 + start * 2 + (end - start + 1 - query.length) * 3 + extra;
}

function ranked(list: Suggestion[], typed: string) {
  const query = lower(typed);
  if (!query) return list;
  return list
    .map((item) => ({
      item,
      score: Math.min(score(item.name, query, 0, true), score(item.hint ?? "", query, 20, false)),
    }))
    .filter((row) => row.score < Infinity)
    .sort((a, b) => a.score - b.score)
    .map((row) => row.item);
}

const isSkill = (item: Suggestion) => !!item.skill || !!item.path;

/**
 * The commands and skills to offer for the word being typed. `skills` are the project's, which
 * carry a path. The agent runs a command only at the start of a message.
 */
export function suggestionsFor(
  token: string,
  skills: Suggestion[],
  agent: AgentCommand[],
  {
    atStart,
    skillsWithCommands,
    sideChats,
  }: { atStart: boolean; skillsWithCommands: boolean; sideChats: boolean },
) {
  const query = token.slice(1);
  if (token[0] === ":") return ranked(skills, query).slice(0, limit);
  const native = [...new Map(agent.map((command) => [command.name, command])).values()].map(
    ({ name, description, hint, skill }) => ({
      name,
      hint: [hint, description].filter(Boolean).join(" · "),
      agent: true as const,
      skill,
    }),
  );
  const described = skills.map((item) => ({
    ...item,
    hint: native.find(({ name, hint }) => name === item.name && hint)?.hint ?? item.hint,
  }));
  const allSkills = [
    ...described,
    ...without(
      native.filter((item) => item.skill),
      skills,
    ),
  ];
  if (token[0] === "$") return ranked(allSkills, query).slice(0, limit);
  const mine = own.filter(
    ({ name }) => (atStart || anywhere.includes(name)) && (sideChats || !aside.includes(name)),
  );
  const spelled = (list: Suggestion[]) => list.map((item) => ({ ...item, sign: "$" as const }));
  const list: Suggestion[] = atStart
    ? [
        ...mine,
        ...without(native, own).filter((item) => !item.skill || skillsWithCommands),
        ...spelled(without(skills, native)),
      ]
    : [...mine, ...spelled(skillsWithCommands ? allSkills : skills)];
  const skill = /^skill(?::(.*))?$/i.exec(query);
  return (skill ? ranked(list.filter(isSkill), skill[1] ?? "") : ranked(list, query)).slice(0, limit);
}

const inFolder = (path: string) => ({ name: path + "/", path, directory: true });

/** Every folder that holds one of the files. */
export function foldersOf(paths: string[]) {
  const folders = new Set<string>();
  for (const path of paths)
    for (let at = path.lastIndexOf("/"); at > 0; at = path.lastIndexOf("/", at - 1)) {
      const folder = path.slice(0, at);
      if (folders.has(folder)) break;
      folders.add(folder);
    }
  return folders;
}

/**
 * Files and folders for what follows "@". `listed` is what the folder in `query` holds, which
 * includes files Git ignores. `project` has the files and folders of the whole project.
 */
export function fileSuggestions(
  query: string,
  open: string[],
  listed: { path: string; directory: boolean }[],
  project: { paths: string[]; folders: Set<string> },
): Suggestion[] {
  const rows = listed.map(({ path, directory }) => (directory ? inFolder(path) : { name: path, path }));
  if (!query || query.endsWith("/")) {
    const tabs = query ? [] : open.map((path) => ({ name: path, path, hint: "Open" }));
    return [...tabs, ...rows.filter(({ path }) => query || !open.includes(path))];
  }
  const here = new Set(listed.filter((entry) => entry.directory).map((entry) => entry.path));
  const all = new Set([...listed.map(({ path }) => path), ...project.folders, ...project.paths]);
  return filePicks(`"${query}"`, open, [...all])
    .slice(0, limit)
    .map(({ path }) =>
      here.has(path) || project.folders.has(path) ? inFolder(path) : { name: path, path },
    );
}

/** A skill's instructions, without the YAML block they start with. */
export const skillText = (file: string) =>
  file.replace(/^\uFEFF?---[ \t]*\r?\n(?:[\s\S]*?\r?\n)??(?:---|\.\.\.)[ \t]*(?=\r?\n|$)/, "").trim();
