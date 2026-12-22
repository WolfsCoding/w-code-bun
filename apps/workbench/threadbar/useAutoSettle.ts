import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import type { Preferences } from "../../../packages/preferences";
import type { State, Thread } from "../../../packages/protocol";
import { linkOf, samePull } from "../../../packages/pulls/model";
import { callIn } from "../api";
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
      const links = latest.current.threads
        .filter((t) => !t.settled)
        .flatMap((t) => {
          const root = latest.current.rootOf(t);
          return root ? (t.pullRequests ?? []).map((link) => ({ link, root })) : [];
        })
        .filter(({ link }) => link.state === "open");
      const distinct = links.filter(
        ({ link }, i) => links.findIndex((other) => samePull(other.link, link)) === i,
      );
      for (const { link: asked, root } of distinct) {
        const { repository, number, state } = asked;
        // Offline or signed out. The next round asks again.
        const found = await callIn(root, "pull", { repository, number }).catch(() => undefined);
        if (!active) return;
        if (!found || found.state === state) continue;
        const link = linkOf(found);
        set((s) => ({
          ...s,
          threads: s.threads.map((t) =>
            t.pullRequests?.some((l) => samePull(l, link))
              ? { ...t, pullRequests: t.pullRequests.map((l) => (samePull(l, link) ? link : l)) }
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
