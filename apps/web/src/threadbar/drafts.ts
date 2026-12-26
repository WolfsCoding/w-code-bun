// What is listed follows T3 Code's useSidebarDrafts. See licenses/t3code.txt.
import { useState } from "react";
import type { Thread } from "@w-code/contracts";
import { isBlank, isUnsent } from "../app/state";

/**
 * The threads that hold something unsent and were never sent, newest first. The open one keeps the
 * row it had when it was opened, so one that is written for the first time shows once it is left.
 */
export function useDrafts(threads: Thread[], current: string | null) {
  const written = threads.filter((t) => !t.side && isUnsent(t) && !isBlank(t));
  const ids = written.map((t) => t.id).join();
  const here = written.find((t) => t.id === current);
  const [seen, see] = useState({ current, ids, open: here });
  if (seen.current !== current || seen.ids !== ids) {
    const known = seen.current === current ? seen.open : here && seen.ids.includes(here.id) && here;
    see({ current, ids, open: (here && known) || undefined });
  }
  const open = here && seen.open;
  return [...written.filter((t) => t !== here), ...(open ? [open] : [])].sort(
    (a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0),
  );
}
