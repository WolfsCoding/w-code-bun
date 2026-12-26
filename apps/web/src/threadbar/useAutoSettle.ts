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
  preferences: Preferences,
  /** The root of a thread's workspace. Its pull requests are asked for there. */
  rootOf: (thread: Thread) => string | undefined,
) {
  const {
    autoSettleMerged: merged,
    autoSettleInactive: inactive,
    autoSettleDays: days,
    autoSettleKeepPulls: keepPulls,
  } = preferences;
  const latest = useRef({ threads: state.threads, status, rootOf });
  latest.current = { threads: state.threads, status, rootOf };
  const open = useRef(new Set<string>());
  useEffect(() => {
    const done = finishedPulls(state.threads, status, open.current);
    if (!merged || !done.length) return;
    set((s) => ({
      ...s,
      threads: s.threads.map((t) =>
        done.includes(t.id) ? { ...t, ...placement("Settled", Date.now()) } : t,
      ),
    }));
  }, [state.threads, status]);
  useEffect(() => {
    if (!inactive) return;
    const settle = () =>
      set((s) => settleInactive(s, latest.current.status, { days, keepPulls }, Date.now()));
    settle();
    const timer = setInterval(settle, 60_000);
    return () => clearInterval(timer);
  }, [inactive, days, keepPulls]);
  const follows = merged || (inactive && keepPulls);
  useEffect(() => {
    if (!follows) return;
    let active = true;
    async function check() {
      // One question for each repository, whatever the number of its pull requests.
      const asked = new Map<string, { root: string; refs: PullRef[] }>();
      for (const t of latest.current.threads) {
        const root = t.settled ? undefined : latest.current.rootOf(t);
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
  }, [follows]);
}
