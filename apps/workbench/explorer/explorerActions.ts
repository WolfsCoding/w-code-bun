import type { Dispatch, SetStateAction } from "react";
import type { State, Thread } from "../../../packages/protocol";
import type { Workspace } from "../app/workspace";
import type { ExplorerActions } from "./Actions";
import { contains, previewTab, reconcileThread } from "./tabs";

type Buffers = Record<string, { text: string; saved: string; version: string }>;
type Host = {
  ws: Workspace;
  thread: Thread;
  /** Every thread that works in `ws`, the selected one included. They share its files. */
  threads: Thread[];
  /** The open files of `ws`, by path. */
  buffers: Buffers;
  set: Dispatch<SetStateAction<State>>;
  update: (change: (buffers: Buffers) => Buffers) => void;
  patch: (fields: Partial<Thread>) => void;
  release: (path: string) => void;
  open: (path: string) => void;
  chat: () => void;
  revealId: number;
  reveal: () => void;
};

/** What the explorer of the selected thread can do to its tabs and files. */
export function explorerActions({
  ws,
  thread,
  threads,
  buffers,
  set,
  update,
  patch,
  release,
  open,
  chat,
  revealId,
  reveal,
}: Host): ExplorerActions {
  function discard(paths: string[]) {
    if (!paths.length) return;
    update((old) => {
      const next = { ...old };
      for (const path of paths) delete next[path];
      return next;
    });
    setTimeout(() => paths.forEach(release), 0);
  }
  const dirty = (path: string) => buffers[path]?.text !== buffers[path]?.saved;
  return {
    revealId,
    open,
    buffer: (path) => (Object.hasOwn(buffers, path) ? buffers[path].text : undefined),
    preview(path) {
      const next = previewTab(thread, path, dirty);
      const old = thread.preview;
      if (
        old &&
        next.tabs &&
        !next.tabs.includes(old) &&
        !threads.some((t) => t.id !== thread.id && t.tabs.includes(old))
      )
        discard([old]);
      patch(next);
    },
    mention(text) {
      patch({ draft: thread.draft + (/\S$/.test(thread.draft) ? " " : "") + text + " " });
      chat();
    },
    async mutate(op) {
      const windows = ws.root.includes("\\");
      const affected = (path: string) =>
        contains(op.path, path, windows) || (op.kind === "rename" && contains(op.to, path, windows));
      const paths = Object.keys(buffers).filter(affected);
      const unsaved = paths.find(dirty);
      if (unsaved) throw Error("Save or discard unsaved changes in " + unsaved + " first.");
      await ws.call("changeEntry", op);
      discard(paths);
      const here = new Set(threads.map((t) => t.id));
      set((state) => ({
        ...state,
        threads: state.threads.map((t) => (here.has(t.id) ? reconcileThread(t, op, windows) : t)),
      }));
      reveal();
    },
  };
}
