import { mkdirSync, rmSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { siteOf, type Download } from "./types";

const maxWaiting = 20;
const maxBytes = 2 * 1024 * 1024 * 1024;

/** A page chose this name, so it may try to be a path, or to hide its ending behind a text direction. */
export const downloadName = (name: string) =>
  name
    .replace(/[\p{Cc}\p{Cf}<>:"/\\|?*]/gu, "_")
    .replace(/[. ]+$/, "")
    .slice(-120) || "download";

/**
 * What pages sent, until the user saves or discards it. Nothing here is opened or run. A file has
 * no name of its own, only the id of its download, and none outlives the app.
 */
export function downloads(folder: string, changed: (thread: string) => void) {
  try {
    rmSync(folder, { recursive: true, force: true });
  } catch {
    // Something still reads an old file. The next start gets it.
  }
  const all = new Map<string, Download[]>();
  let reporting: Timer | undefined;
  const due = new Set<string>();
  const find = (id: string) => {
    for (const [thread, list] of all) {
      const item = list.find((item) => item.id === id);
      if (item) return { thread, list, item };
    }
  };
  function update(id: string, patch: Partial<Download>) {
    const found = find(id);
    if (!found) return;
    const { thread, list, item } = found;
    all.set(
      thread,
      list.map((other) => (other === item ? { ...item, ...patch } : other)),
    );
    if (patch.state) return changed(thread);
    // Chromium tells every few kilobytes, and a line of text needs no more than this.
    due.add(thread);
    reporting ??= setTimeout(() => {
      reporting = undefined;
      for (const thread of due) if (all.has(thread)) changed(thread);
      due.clear();
    }, 250);
  }
  const remove = (id: string) => rm(join(folder, id), { force: true, maxRetries: 5 }).catch(() => {});
  return {
    folder,
    list: (thread: string) => all.get(thread) ?? [],
    get running() {
      return [...all.values()].flat().some((item) => item.state === "running");
    },
    /** False when there is no room for it, so it should be cancelled. */
    begin(thread: string, id: string, url: string, name: string) {
      const list = all.get(thread) ?? [];
      if (list.length >= maxWaiting) return false;
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      all.set(thread, [
        ...list,
        { id, name: downloadName(name), site: siteOf(url), size: 0, received: 0, state: "running" },
      ]);
      changed(thread);
      return true;
    },
    /** False when the file got too large and should be cancelled. */
    progress(id: string, state: string, received: number, size: number) {
      if (find(id)?.item.state !== "running") return true;
      if (Math.max(received, size) > maxBytes) {
        update(id, { state: "failed" });
        return false;
      }
      if (state === "canceled") update(id, { state: "failed" });
      else update(id, { received, size, ...(state === "completed" ? { state: "done" } : {}) });
      return true;
    },
    /** The browser of these is gone, and took what was under way with it. */
    interrupt(ids: Set<string>) {
      for (const item of [...all.values()].flat())
        if (item.state === "running" && ids.has(item.id)) update(item.id, { state: "failed" });
    },
    drop(id: string) {
      const found = find(id);
      if (!found) return;
      all.set(
        found.thread,
        found.list.filter((item) => item !== found.item),
      );
      void remove(id);
      changed(found.thread);
    },
    forget(thread: string) {
      for (const { id } of all.get(thread) ?? []) void remove(id);
      all.delete(thread);
    },
    /** The bytes, for the user's own "Save as". */
    file(id: string) {
      if (find(id)?.item.state !== "done") throw Error("This download is no longer there.");
      return new Response(Bun.file(join(folder, id)), {
        headers: {
          "Content-Type": "application/octet-stream",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    },
    close() {
      clearTimeout(reporting);
      rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
}
