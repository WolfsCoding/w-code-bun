import { useEffect, useState } from "react";
import { sameValue } from "../../../packages/preferences";
import type { Thread } from "../../../packages/protocol";
import { call } from "../app/api";
import { delegatesOf, nativeSubagents } from "../chat/delegates";
import type { Drawer } from "../terminal/layout";
import type { RowFacts } from "./RowItems";

/**
 * The branch of each open checkout by its root. The user and agents switch branches outside the
 * app too, so it looks again when the window gets the focus, twice a minute and when `changed` does.
 */
function useBranches(changed: string) {
  const [branches, set] = useState<Record<string, string>>({});
  useEffect(() => {
    let active = true;
    async function look() {
      if (document.hidden) return;
      const next = await call("checkedOut").catch(() => undefined);
      if (active && next) set((old) => (sameValue(old, next) ? old : next));
    }
    void look();
    const timer = setInterval(look, 30000);
    window.addEventListener("focus", look);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener("focus", look);
    };
  }, [changed]);
  return branches;
}

/** What the rows of the sidebar show about a thread besides what it holds itself. */
export function useRowFacts({
  threads,
  status,
  drawers,
  branch,
  scratch,
  rootOf,
}: {
  threads: Thread[];
  status: Record<string, string>;
  drawers: Map<string, Drawer>;
  /** The branch of the workspace on screen, which the app can switch itself. */
  branch?: string;
  scratch?: string;
  rootOf: (thread: Thread) => string | undefined;
}) {
  const running = Object.keys(status).filter((id) => status[id]);
  const branches = useBranches([branch, ...running].join());
  return (thread: Thread): RowFacts => ({
    branch: thread.project === scratch ? undefined : branches[rootOf(thread) ?? ""],
    terminals: (drawers.get(thread.id)?.panes ?? []).reduce((sum, { tabs }) => sum + tabs.length, 0),
    subagents:
      delegatesOf(threads, thread.id).filter(({ id }) => status[id]).length +
      (status[thread.id]
        ? nativeSubagents(thread).filter((step) => step.status === "running").length
        : 0),
  });
}
