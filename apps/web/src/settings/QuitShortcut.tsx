import { useEffect, useRef, useState } from "react";
import type { Preferences } from "@w-code/preferences";
import { pressed } from "@w-code/preferences/keymap";
import { call } from "../app/api";
import { t } from "../i18n";

const holdMs = 1200;
const doubleMs = 500;

/** Only the desktop workbench owns Ctrl/Cmd+Q. The File menu still quits directly. */
export function QuitShortcut({
  mode,
  report,
}: {
  mode: Preferences["confirmQuit"];
  report: (error: unknown) => void;
}) {
  const mac = navigator.platform.startsWith("Mac");
  const shortcut = mac ? "⌘Q" : "Ctrl+Q";
  const [visible, show] = useState(false);
  const overlay = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (visible) overlay.current?.showPopover();
  }, [visible]);
  useEffect(() => {
    let down = false;
    let previous = -Infinity;
    let timer: number | undefined;
    function cancel() {
      clearTimeout(timer);
      previous = -Infinity;
      down = false;
      show(false);
    }
    function quit() {
      cancel();
      void call("quit").catch(report);
    }
    const modifier = mac ? "Meta" : "Control";
    function keydown(event: KeyboardEvent) {
      if (event.key === modifier) return;
      const chord = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      if (
        !chord ||
        event.altKey ||
        event.shiftKey ||
        event.isComposing ||
        !pressed(event).includes("Ctrl+q")
      )
        return cancel();
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.repeat || down) return;
      const now = performance.now();
      if (mode === "direct" || now - previous <= doubleMs) return quit();
      previous = now;
      down = true;
      show(true);
      clearTimeout(timer);
      timer = window.setTimeout(mode === "hold" ? quit : cancel, mode === "hold" ? holdMs : doubleMs);
    }
    function keyup(event: KeyboardEvent) {
      if (!down || (event.key.toLowerCase() !== "q" && event.code !== "KeyQ" && event.key !== modifier))
        return;
      down = false;
      if (mode === "hold") {
        clearTimeout(timer);
        timer = window.setTimeout(cancel, holdMs);
      }
    }
    window.addEventListener("keydown", keydown, true);
    window.addEventListener("keyup", keyup, true);
    window.addEventListener("blur", cancel);
    return () => {
      cancel();
      window.removeEventListener("keydown", keydown, true);
      window.removeEventListener("keyup", keyup, true);
      window.removeEventListener("blur", cancel);
    };
  }, [mac, mode, report]);
  return visible ? (
    <div ref={overlay} className="quit-hint" popover="manual" role="status">
      {mode === "hold"
        ? t("Hold {shortcut} or press twice to quit", { shortcut })
        : t("Press {shortcut} again to quit", { shortcut })}
    </div>
  ) : null;
}
