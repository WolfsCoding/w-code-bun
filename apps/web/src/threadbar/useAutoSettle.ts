import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import type { Preferences } from "@w-code/preferences";
import type { State, Thread } from "@w-code/contracts";
import { pullRef, samePull, type PullRef } from "@w-code/pulls/model";
import { callIn } from "../app/api";
import { finishedPulls, settleInactive, type Status } from "./autoSettle";
import { placement } from "./model";

export function useAutoSettle(
  state: State,
  set: Dispatch<SetStateAction<State>>,
  status: Status,
  preferencesOf: (project: string) => Preferences,
  settingsVersion: object,
  /** The root of a thread's workspace. Its pull requests are asked for there. */
  rootOf: (thread: Thread) => string | undefined,
) {
  const latest = useRef({ threads: state.threads, status, rootOf, preferencesOf });
  latest.current = { threads: state.threads, status, rootOf, preferencesOf };
  const open = useRef(new Map<string, PullRef[]>());
  useEffect(() => {
    const done = finishedPulls(
      state.threads,
      status,
      open.current,
      (project) => preferencesOf(project).autoSettleMerged,
    );
    if (!done.length) return;
    set((s) => ({
      ...s,
      threads: s.threads.map((t) =>
        done.includes(t.id) ? { ...t, ...placement("Settled", Date.now()) } : t,
      ),
    }));
  }, [state.threads, status]);
  useEffect(() => {
    const settle = () =>
      set((s) => {
        const current = latest.current;
        const rules = new Map<string, Preferences>();
        return settleInactive(
          s,
          current.status,
          (project) => {
            if (!rules.has(project)) rules.set(project, current.preferencesOf(project));
            const prefs = rules.get(project)!;
            return prefs.autoSettleInactive
              ? { days: prefs.autoSettleDays, keepPulls: prefs.autoSettleKeepPulls }
              : undefined;
          },
          Date.now(),
        );
      });
    settle();
    const timer = setInterval(settle, 60_000);
    return () => clearInterval(timer);
  }, [settingsVersion]);
  // Closing a PR always settles its thread, even when settling on merge is off.
  useEffect(() => {
    let active = true;
    async function check() {
      // One question for each repository, whatever the number of its pull requests.
      const asked = new Map<string, { root: string; refs: PullRef[] }>();
      for (const t of latest.current.threads) {
        if (t.archivedAt || t.neverAutoSettle || t.settled || !t.pullRequests?.length) continue;
        const root = latest.current.rootOf(t);
        if (!root) continue;
        for (const link of t.pullRequests ?? []) {
          if (link.state !== "open") continue;
          const key = `${link.host ?? ""}/${link.repository.toLowerCase()}`;
          const { refs } = asked.get(key) ?? asked.set(key, { root, refs: [] }).get(key)!;
          if (!refs.some((ref) => samePull(ref, link))) refs.push(pullRef(link));
        }
      }
      for (const { root, refs } of asked.values()) {
        // Offline or signed out. The next round asks again.
        const found = await callIn(root, "pullLinks", refs).catch(() => []);
        if (!active) return;
        const closed = found.filter((link) => link.state !== "open");
        if (!closed.length) continue;
        const now = <T extends PullRef>(link: T) => closed.find((l) => samePull(l, link)) ?? link;
        set((s) => ({
          ...s,
          threads: s.threads.map((t) =>
            t.pullRequests?.some((link) => now(link) !== link)
              ? { ...t, pullRequests: t.pullRequests.map(now) }
              : t,
          ),
        }));
      }
    }
    void check();
    const timer = setInterval(check, 300_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);
}
