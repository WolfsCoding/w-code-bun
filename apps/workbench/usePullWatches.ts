import { useEffect, useRef } from "react";
import type { Thread } from "../../packages/protocol";
import { linkOf, samePull, type PullLink, type PullRef } from "../../packages/pulls/model";
import {
  FAILURE_LIMIT,
  readWatch,
  unreadable,
  WATCH_INTERVAL,
  type PullWatch,
} from "../../packages/pulls/watch";
import { callIn } from "./api";
import { isClosed } from "./state";

type Patch = (change: (thread: Thread) => Partial<Thread>, id: string) => void;

export function withoutWatch(thread: Thread, pull: PullRef): Partial<Thread> {
  const left = thread.watching?.filter((watch) => !samePull(watch, pull));
  return { watching: left?.length ? left : undefined };
}

/**
 * Reads the pull requests that threads watch and wakes each thread with what is new. A thread
 * that works, or that has a message waiting, is left alone until it is done.
 */
export function usePullWatches(
  threads: Thread[],
  status: Record<string, string>,
  rootOf: (thread: Thread) => string | undefined,
  patch: Patch,
  /** Queues a message together with a change of the thread, and starts it. */
  wake: (id: string, text: string, change: (thread: Thread) => Partial<Thread>) => void,
) {
  const latest = useRef({ threads, status, rootOf, patch, wake });
  latest.current = { threads, status, rootOf, patch, wake };
  const failed = useRef(new Map<string, number>());
  const watching = threads.some((thread) => thread.watching?.length);
  useEffect(() => {
    if (!watching) return;
    let active = true;
    let busy = false;
    const idle = (id: string) => {
      const thread = latest.current.threads.find((t) => t.id === id);
      return thread && !latest.current.status[id] && !thread.queue?.length ? thread : undefined;
    };
    type Result = { watch: PullWatch; link?: PullLink } & ReturnType<typeof readWatch>;
    async function read(watch: PullWatch, root: string): Promise<Result> {
      const { repository, number } = watch;
      try {
        const item = await callIn(root, "pull", { repository, number });
        failed.current.delete(watch.id);
        return { watch, link: linkOf(item), ...readWatch(watch, item) };
      } catch (error) {
        const count = (failed.current.get(watch.id) ?? 0) + 1;
        failed.current.set(watch.id, count);
        if (count < FAILURE_LIMIT) return { watch, next: watch };
        failed.current.delete(watch.id);
        return {
          watch,
          news: unreadable(watch, error instanceof Error ? error.message : String(error)),
        };
      }
    }
    async function sweep() {
      // Without a network every read would fail and end the watch.
      if (busy || !navigator.onLine) return;
      busy = true;
      try {
        for (const { id } of latest.current.threads) {
          const thread = idle(id);
          if (!thread?.watching?.length) continue;
          if (isClosed(thread) || thread.archivedAt) {
            latest.current.patch(() => ({ watching: undefined }), id);
            continue;
          }
          const root = latest.current.rootOf(thread);
          if (!root) continue;
          const results = await Promise.all(thread.watching.map((watch) => read(watch, root)));
          // The next round reads again what a turn that started meanwhile would have missed.
          const now = idle(id);
          if (!active) return;
          if (!now) continue;
          const held = results.filter(({ watch }) => now.watching?.some((w) => w.id === watch.id));
          const news = held.flatMap((result) => result.news ?? []);
          const change = (t: Thread): Partial<Thread> => {
            const left = (t.watching ?? []).flatMap((watch) => {
              const result = held.find((r) => r.watch.id === watch.id);
              return result ? (result.next ?? []) : watch;
            });
            return {
              watching: left.length ? left : undefined,
              pullRequests: t.pullRequests?.map(
                (link) => held.find((r) => r.link && samePull(r.link, link))?.link ?? link,
              ),
            };
          };
          if (news.length) latest.current.wake(id, news.join("\n\n"), change);
          else if (held.some(({ watch, next }) => JSON.stringify(watch) !== JSON.stringify(next)))
            latest.current.patch(change, id);
        }
      } finally {
        busy = false;
      }
    }
    void sweep();
    const timer = setInterval(() => void sweep(), WATCH_INTERVAL);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [watching]);
}
