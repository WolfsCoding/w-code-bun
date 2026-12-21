import type { Access, Provider, AgentEvent } from "../agents";
export type { Access, Provider, AgentEvent };
export type Message = { role: "user" | "assistant" | "error"; text: string };
export type Thread = {
  id: string;
  title: string;
  provider: Provider;
  model: string;
  effort?: "low" | "medium" | "high";
  access: Access;
  sessionId?: string;
  parent?: string;
  settled: boolean;
  pinned: boolean;
  updated: number;
  messages: Message[];
  tabs: string[];
  active: string;
  draft: string;
};
export type Theme = "dark" | "light" | "midnight";
export type State = {
  local?: import("../extensions").LocalExtension[];
  recovery?: Record<string, { text: string; saved: string; version: string }>;
  threads: Thread[];
  current: string;
  installed: string[];
  theme: Theme;
  fontSize: number;
  wordWrap: boolean;
};
export type Entry = { name: string; path: string; directory: boolean };
export type Repo = { branch: string; changes: { path: string; status: string }[] };
export type Match = { path: string; line: number; text: string };
export type Worktree = {
  path: string;
  branch: string;
  head: string;
  current: boolean;
  locked: boolean;
  unavailable: boolean;
};
export type WorktreeCatalog = {
  trees: Worktree[];
  bases: { ref: string; commit: string }[];
};
export type WorktreeRequest =
  { kind: "open"; path: string } | { kind: "create"; branch: string; ref: string; commit: string };
export type Info = {
  worktrees?: boolean;
  root: string;
  name: string;
  providers: Record<Provider, boolean>;
  windows: boolean;
  desktop: boolean;
  state: State | null;
};
export type Job = Pick<Thread, "id" | "provider" | "model" | "effort" | "access" | "sessionId"> & {
  prompt: string;
};
export type WireEvent = AgentEvent | { type: "error" | "end"; value: string };
export type Methods = {
  init: () => Info;
  persist: (state: State) => boolean;
  list: (path: string) => Entry[];
  read: (path: string) => { text: string; version: string };
  save: (path: string, text: string, version: string | null) => { version: string };
  search: (query: string) => Match[];
  git: () => Repo;
  worktrees: () => WorktreeCatalog;
  openWorktree: (request: WorktreeRequest) => { url?: string };
  diff: (path: string) => string;
  open: (target: "workspace" | "frontend" | "builtin") => boolean;
  cancel: (id: string) => boolean;
};
