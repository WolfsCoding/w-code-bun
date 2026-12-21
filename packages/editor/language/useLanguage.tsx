import { useEffect, useLayoutEffect, useRef, useState, type RefObject, type PointerEvent } from "react";
import type { Problem } from "./protocol";
import type { TextBuffer } from "../model";
import { query, supported } from "./client";
import { suggestions } from "../completion";
import "./language.css";

type Location = { x: number; y: number; position: number };
type Hint = Location & { info?: string; problem?: Problem };
const listeners = new Set<() => void>();
export function projectChanged() {
  for (const notify of listeners) notify();
}

// The textarea owns hit testing. Read painted token rectangles after hover settles,
// so wrapped lines, horizontal scroll and non-ASCII text use the browser's layout.
function hit(input: HTMLTextAreaElement, x: number, y: number): Location | undefined {
  const owner = input.parentElement!;
  const box = owner.getBoundingClientRect();
  for (const row of owner.querySelectorAll(".we-row")) {
    const rect = row.getBoundingClientRect();
    if (y < rect.top || y >= rect.bottom) continue;
    for (const span of row.querySelectorAll<HTMLElement>("[data-we-at]")) {
      for (const token of span.getClientRects()) {
        if (x >= token.left && x < token.right && y >= token.top - 2 && y <= token.bottom + 2)
          return {
            x: Math.max(0, token.left - box.left),
            y: token.bottom - box.top,
            position: Number(span.dataset.weAt),
          };
      }
    }
  }
}

export function useLanguage(
  path: string,
  text: string,
  buffers: Map<string, TextBuffer>,
  input: RefObject<HTMLTextAreaElement | null>,
) {
  const [problems, setProblems] = useState<Problem[]>([]);
  const [hint, setHint] = useState<Hint | null>(null);
  const [list, suggest] = useState<(ReturnType<typeof suggestions> & { semantic?: boolean }) | null>(
    null,
  );
  const pending = useRef<AbortController | null>(null);
  const hover = useRef<AbortController | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const enabled = supported(path, text);
  const keyboardActive = useRef(false);
  function hide() {
    keyboardActive.current = false;
    window.clearTimeout(timer.current);
    hover.current?.abort();
    hover.current = null;
    setHint(null);
  }
  function dismiss() {
    hide();
    pending.current?.abort();
    suggest(null);
  }

  useLayoutEffect(() => {
    if (enabled) projectChanged();
    hide();
    return () => {
      window.clearTimeout(timer.current);
      hover.current?.abort();
    };
  }, [text, enabled]);
  useEffect(() => {
    if (!enabled) {
      setProblems([]);
      return;
    }
    let timeout: number;
    let check: AbortController;
    function schedule() {
      check?.abort();
      check = new AbortController();
      const { signal } = check;
      window.clearTimeout(timeout);
      setProblems((previous) => (previous.length ? [] : previous));
      timeout = window.setTimeout(async () => {
        const reply = await query({ path, kind: "check", position: 0 }, buffers, signal);
        if (!signal.aborted && reply?.problems) setProblems(reply.problems);
      }, 450);
    }
    schedule();
    listeners.add(schedule);
    return () => {
      listeners.delete(schedule);
      window.clearTimeout(timeout);
      check.abort();
    };
  }, [enabled, path, buffers]);
  useEffect(() => () => pending.current?.abort(), []);

  function complete(value: string, position: number) {
    pending.current?.abort();
    const local = suggestions(buffers.values(), value, position);
    suggest(local);
    if (!supported(path, value)) return;
    const controller = (pending.current = new AbortController());
    void query({ path, kind: "complete", position }, buffers, controller.signal).then((reply) => {
      const items = reply?.items;
      if (!items?.length || input.current?.value !== value || input.current.selectionEnd !== position)
        return;
      // Preserve keyboard navigation if the user already started using the fallback.
      suggest((current) => (current === local ? { ...local, items, semantic: true } : current));
    });
  }
  function inspect(point: Location) {
    const problem = problems.find((d) => point.position >= d.start && point.position < d.end);
    if (problem) setHint({ ...point, problem });
    const controller = (hover.current = new AbortController());
    void query({ path, kind: "hover", position: point.position }, buffers, controller.signal).then(
      (reply) => {
        if (!controller.signal.aborted && reply?.info) setHint({ ...point, problem, info: reply.info });
      },
    );
  }
  function pointer(event: PointerEvent<HTMLTextAreaElement>) {
    if (!enabled || event.buttons || list) return;
    const { clientX, clientY } = event;
    hide();
    timer.current = window.setTimeout(() => {
      if (!input.current) return;
      const point = hit(input.current, clientX, clientY);
      if (point) inspect(point);
    }, 320);
  }
  function keyboardHint(position: number) {
    hide();
    if (enabled) {
      keyboardActive.current = true;
      inspect({ position, x: 12, y: 0 });
    }
  }
  return {
    enabled,
    keyboardActive,
    problems,
    hint,
    hide,
    dismiss,
    pointer,
    keyboardHint,
    list,
    suggest,
    complete,
  };
}

export function LanguageHint({ hint, height }: { hint: Hint; height: number }) {
  const above = hint.y > height / 2;
  return (
    <div
      role="tooltip"
      className="we-hover"
      style={{
        left: "clamp(0px, " + hint.x + "px, 100% - 360px)",
        ...(above ? { bottom: height - hint.y + 22 } : { top: hint.y + 5 }),
      }}
    >
      {hint.info && <div>{hint.info}</div>}
      {hint.problem && (
        <div className="we-message">
          {hint.problem.message} <span>ts({hint.problem.code})</span>
        </div>
      )}
    </div>
  );
}
