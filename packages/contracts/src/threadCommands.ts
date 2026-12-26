import type { Access } from "@w-code/agents/access";

/** How a turn ended. */
export type Outcome = "completed" | "failed" | "stopped";
export type ThreadStatus = Outcome | "working" | "needs input" | "idle";
/** Who works on a thread. `provider` is the id of an account, which is the provider's name for its first one. */
export type ThreadModel = { provider: string; model: string; effort?: string };
export type ThreadStart = {
  /** Its id, its folder or a path inside it. */
  project: string;
  message: string;
  title?: string;
  access?: Access;
  /** The branch a new worktree starts from. Without one it works in the project's folder. */
  worktree?: string;
} & Partial<ThreadModel>;
export type ThreadRow = {
  id: string;
  project: string;
  title: string;
  status: ThreadStatus;
  updated: number;
};
export type ThreadView = ThreadRow &
  ThreadModel & {
    access: Access;
    worktree?: string;
    error?: string;
    /** `from` is the title of the thread whose agent sent it, or who else did. The user sent the others. */
    messages: { role: "user" | "assistant" | "error"; text: string; from?: string }[];
  };
export type ThreadReply = {
  thread: string;
  turn: string;
  status: Exclude<ThreadStatus, "idle">;
  reply?: string;
  error?: string;
};
export type ThreadMethods = {
  threadStart: (start: ThreadStart) => { thread: string; turn: string; title: string };
  /** `answered` when it answered the question the thread waits with. */
  threadSend: (id: string, message: string) => { thread: string; turn: string; answered: boolean };
  /** Waits until the turn ends, asks the user something, or a while has passed. */
  threadWait: (id: string, turn: string) => ThreadReply;
  /** `project` is given as in `ThreadStart`. The latest one comes first. */
  threadList: (project: string) => ThreadRow[];
  threadShow: (id: string, messages: number) => ThreadView;
  /** Puts a thread away as done, or back in the list. */
  threadSettle: (id: string, settled: boolean) => { thread: string; settled: boolean };
  /** Saves what is given and returns how the thread is set up. */
  threadConfigure: (id: string, wanted: Partial<ThreadModel>) => ThreadModel;
};
