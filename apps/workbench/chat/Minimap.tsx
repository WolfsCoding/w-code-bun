// Follows T3 Code's TimelineMinimap.tsx.
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import type { Message } from "../../../packages/protocol";
import { commandOf } from "../../../packages/preferences/keys";
import { plain } from "./reply/find";
import { markCount, markOf, seen, turnAt, turnsOf } from "./turns";
import "./minimap.css";

type Measured = { current: number; first: number; last: number; end: boolean; gutter: number };
const same = (a: Measured, b: Measured) =>
  (Object.keys(a) as (keyof Measured)[]).every((key) => a[key] === b[key]);

/** One mark per message of the user, beside the conversation. It previews turns and goes to them. */
export function Minimap({
  log,
  messages,
  start,
  jump,
}: {
  log: RefObject<HTMLDivElement | null>;
  messages: Message[];
  /** The first message that is rendered. */
  start: number;
  /** Scrolls to a message, which may not be rendered yet. */
  jump: (index: number) => void;
}) {
  const turns = useMemo(() => turnsOf(messages), [messages]);
  const count = turns.length;
  const [view, setView] = useState<Measured>({ current: 0, first: 0, last: 0, end: true, gutter: 0 });
  const [active, setActive] = useState<number>();
  const [height, setHeight] = useState(0);
  const rail = useRef<HTMLDivElement>(null);
  const latest = useRef({ turns, jump });
  latest.current = { turns, jump };

  function look(): Measured {
    const el = log.current!;
    const boxes = Array.from(el.querySelectorAll(".chat-user"), (row) => row.getBoundingClientRect());
    const box = el.getBoundingClientRect();
    return {
      ...seen(latest.current.turns.length, boxes, box),
      end: el.scrollHeight - el.clientHeight - el.scrollTop <= 1,
      gutter: Math.floor((boxes[0]?.left ?? box.left) - box.left),
    };
  }
  function measure() {
    if (latest.current.turns.length < 2) return;
    const next = look();
    setView((old) => (same(old, next) ? old : next));
    setHeight(rail.current?.clientHeight ?? 0);
  }
  useLayoutEffect(measure, [count, start]);
  // A passive effect would clean up too late: the frame could run after the conversation is gone.
  useLayoutEffect(() => {
    const el = log.current!;
    let frame = 0;
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    const observer = new ResizeObserver(later);
    observer.observe(el);
    el.addEventListener("scroll", later, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      el.removeEventListener("scroll", later);
    };
  }, []);

  const go = (turn: number) => latest.current.jump(latest.current.turns[turn].index);
  /** Counts from what is on screen now, as the last scroll may not be measured yet. */
  function step(by: -1 | 1) {
    const { current, end } = look();
    if (latest.current.turns[current + by] && !(by === 1 && end)) go(current + by);
  }
  useEffect(() => {
    function keys(e: KeyboardEvent) {
      const command = commandOf(e);
      if (e.defaultPrevented || (command !== "previousTurn" && command !== "nextTurn")) return;
      // With a side chat open there are two conversations. The keys are for the one in use.
      const side = document.activeElement?.closest(".side-chat") ?? null;
      if (!log.current?.checkVisibility() || log.current.closest(".side-chat") !== side) return;
      e.preventDefault();
      step(command === "nextTurn" ? 1 : -1);
    }
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, []);
  if (count < 2) return null;

  const wide = view.gutter >= 48;
  const current = Math.min(view.current, count - 1);
  const shown = active === undefined ? undefined : Math.min(active, count - 1);
  const preview = shown === undefined ? undefined : turns[shown];
  const at = ({ clientY }: { clientY: number }) => {
    const { top, height } = rail.current!.getBoundingClientRect();
    return turnAt((clientY - top) / height, count);
  };
  return (
    <div className="chat-minimap" data-wide={wide}>
      <div
        ref={rail}
        className="chat-minimap-rail"
        style={{
          height: `min(${(count - 1) * 8}px, max(4rem, 100% - 14.75rem))`,
          left: wide ? 32 : 0,
          width: wide ? Math.min(40, view.gutter - 32) : Math.max(0, Math.min(8, view.gutter)),
        }}
        onWheel={(e) => log.current!.scrollBy({ top: e.deltaY })}
      >
        {wide && (
          <button data-tip aria-label="Previous turn" disabled={!current} onClick={() => step(-1)}>
            <ChevronUp />
          </button>
        )}
        <button
          className="chat-minimap-marks"
          aria-label={
            "Jump to message: " + (preview ? plain(preview.text).slice(0, 200) : "User message")
          }
          onFocus={() => setActive((turn) => turn ?? current)}
          onBlur={() => setActive(undefined)}
          onPointerMove={(e) => {
            if (!e.buttons) setActive(at(e));
          }}
          onPointerLeave={() => setActive(undefined)}
          // The message box keeps the focus.
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => go(e.detail ? at(e) : (shown ?? current))}
          onKeyDown={(e) => {
            const from = shown ?? current;
            const turn = {
              ArrowUp: Math.max(0, from - 1),
              ArrowDown: Math.min(count - 1, from + 1),
              Home: 0,
              End: count - 1,
            }[e.key];
            if (turn !== undefined) setActive(turn);
            else if (e.key === "Escape" && preview) setActive(undefined);
            else return;
            e.preventDefault();
            e.stopPropagation();
          }}
        >
          <Marks
            turns={count}
            marks={markCount(count, height)}
            first={view.first}
            last={view.last}
            active={shown}
          />
        </button>
        {wide && (
          <button
            data-tip
            aria-label="Next turn"
            disabled={current === count - 1 || view.end}
            onClick={() => step(1)}
          >
            <ChevronDown />
          </button>
        )}
        {preview && (
          <div
            className="popup chat-minimap-preview"
            style={{ top: (shown! / (count - 1)) * 100 + "%" }}
          >
            <strong className="clip">{plain(preview.text).slice(0, 200) || "User message"}</strong>
            {preview.reply && <p>{plain(preview.reply.slice(0, 600))}</p>}
          </div>
        )}
      </div>
    </div>
  );
}

const Marks = memo(function Marks({
  turns,
  marks,
  first,
  last,
  active,
}: {
  turns: number;
  marks: number;
  /** The turns on screen, from the first to the last. */
  first: number;
  last: number;
  active?: number;
}) {
  const [from, to] = [markOf(first, turns, marks), markOf(last, turns, marks)];
  const pointed = active === undefined ? undefined : markOf(active, turns, marks);
  return Array.from({ length: marks }, (_, mark) => (
    <span
      key={mark}
      data-seen={mark >= from && mark <= to}
      data-near={pointed === undefined ? undefined : Math.min(3, Math.abs(mark - pointed))}
      style={{ top: (mark / (marks - 1)) * 100 + "%" }}
    />
  ));
});
