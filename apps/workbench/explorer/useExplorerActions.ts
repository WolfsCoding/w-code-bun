import { useState, type Dispatch, type SetStateAction } from "react";
import type { State, Thread } from "../../../packages/protocol";
import { call } from "../api";
import type { ExplorerActions } from "./Actions";
import { contains, previewTab, reconcileThread } from "./tabs";

type Buffers = NonNullable<State["recovery"]>;
type Host = {
  root: string;
  thread: Thread;
  threads: Thread[];
  buffers: Buffers;
  set: Dispatch<SetStateAction<State>>;
  update: Dispatch<SetStateAction<Buffers>>;
  patch: (fields: Partial<Thread>) => void;
  release: (path: string) => void;
  open: (path: string) => void;
  chat: () => void;
};

export function useExplorerActions({
  root,
  thread,
  threads,
  buffers,
  set,
  update,
  patch,
  release,
  open,
  chat,
}: Host) {
  const [revealId, setReveal] = useState(0);
  const reveal = () => setReveal((id) => id + 1);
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
  const actions: ExplorerActions = {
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
      const windows = root.includes("\\");
      const affected = (path: string) =>
        contains(op.path, path, windows) || (op.kind === "rename" && contains(op.to, path, windows));
      const paths = Object.keys(buffers).filter(affected);
      const unsaved = paths.find(dirty);
      if (unsaved) throw Error("Save or discard unsaved changes in " + unsaved + " first.");
      await call("changeEntry", op);
      discard(paths);
      set((state) => ({ ...state, threads: state.threads.map((t) => reconcileThread(t, op, windows)) }));
      reveal();
    },
  };
  return { actions, reveal };
}
