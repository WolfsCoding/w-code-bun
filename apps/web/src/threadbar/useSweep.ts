import { useState, type PointerEvent } from "react";

export type SweepAction = "Settled" | "Active" | "Wake";

/**
 * Pressing a row's Settle, Un-settle or Wake button and dragging to another row does it to every
 * row in between that has the button too. Escape stops it.
 */
export function useSweep(run: (ids: string[], action: SweepAction) => void) {
  const [swept, sweep] = useState<string[]>([]);
  function start(e: PointerEvent<HTMLElement>, action: SweepAction) {
    const own = e.currentTarget.closest<HTMLElement>("[data-thread]");
    const list = own?.closest(".threadbar");
    if (!own || !list || e.button || e.pointerType === "touch") return;
    const rows = [
      ...list.querySelectorAll<HTMLElement>(`[data-thread][data-section="${own.dataset.section}"]`),
    ].filter((row) => row.querySelector(".tb-tools"));
    const from = rows.indexOf(own);
    let ids: string[] = [];
    const until = new AbortController();
    const listen = <Name extends keyof WindowEventMap>(
      name: Name,
      handle: (event: WindowEventMap[Name]) => void,
    ) => window.addEventListener(name, handle, { signal: until.signal, capture: true });
    function end() {
      until.abort();
      sweep([]);
    }
    listen("pointermove", ({ clientY }) => {
      const box = own.getBoundingClientRect();
      const within = clientY >= box.top && clientY <= box.bottom;
      const reached = within
        ? from
        : clientY > box.bottom
          ? rows.findLastIndex((row) => row.getBoundingClientRect().top <= clientY)
          : rows.findIndex((row) => row.getBoundingClientRect().bottom >= clientY);
      const next = rows
        .slice(Math.min(from, reached), Math.max(from, reached) + 1)
        .map((row) => row.dataset.thread!);
      const kept = next.length > 1 ? next : [];
      if (kept.join() === ids.join()) return;
      ids = kept;
      sweep(ids);
    });
    listen("pointerup", () => {
      end();
      // On one row it is a click, which the button handles.
      if (ids.length) run(ids, action);
    });
    listen("pointercancel", end);
    listen("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      end();
    });
  }
  return { swept, start };
}
