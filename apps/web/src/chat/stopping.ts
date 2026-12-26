import { useEffect, useState } from "react";

/** Whether nothing but the conversation can want this key. Escape also closes menus and dialogs. */
export const stops = (e: KeyboardEvent) =>
  !e.repeat &&
  !e.defaultPrevented &&
  (e.target === document.body || (e.target instanceof Element && !!e.target.closest(".agent-chat"))) &&
  !document.querySelector("dialog[open], :popover-open:not([role=tooltip])");

/**
 * T3 Code's useStopPhase: "stopping" until the turn is over, for 10 seconds at most, and "stopped"
 * for a moment after it, while a second click on Stop would land on the button in its place.
 */
export function useStop(busy: boolean, cancel: () => void) {
  const [phase, set] = useState<"stopping" | "stopped">();
  if (phase === "stopping" && !busy) set("stopped");
  if (phase === "stopped" && busy) set(undefined);
  useEffect(() => {
    if (!phase) return;
    const timer = setTimeout(() => set(undefined), phase === "stopping" ? 10_000 : 500);
    return () => clearTimeout(timer);
  }, [phase]);
  function stop() {
    if (phase === "stopping") return;
    set("stopping");
    cancel();
  }
  return [phase, stop] as const;
}

/** Whether Ctrl, or Command on a Mac, is down. It only watches while `active`. */
export function useCtrlHeld(active: boolean) {
  const [held, set] = useState(false);
  useEffect(() => {
    if (!active) return;
    // AltGr reports Ctrl as well.
    const read = (e: KeyboardEvent) => set((e.ctrlKey || e.metaKey) && !e.altKey);
    const release = () => set(false);
    window.addEventListener("keydown", read, true);
    window.addEventListener("keyup", read, true);
    window.addEventListener("blur", release);
    return () => {
      window.removeEventListener("keydown", read, true);
      window.removeEventListener("keyup", read, true);
      window.removeEventListener("blur", release);
      set(false);
    };
  }, [active]);
  return active && held;
}
