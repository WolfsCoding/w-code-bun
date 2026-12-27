import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import type { StepPatches, ToolStep } from "@w-code/agents";
import type { TurnChange } from "@w-code/contracts";
import * as Effect from "effect/Effect";
import { runtime } from "../app/api";
import { followOutputEffect } from "../app/turns";
import { useWorkspace } from "../app/workspace";
import { readAnsi, type AnsiStyle } from "./ansi";
import { grown } from "./reply/grown";

export type RecordedTurn = {
  id: string;
  turnId: string;
  openSubagent: (step: string, alternate?: boolean) => void;
  /** Shows what a step changed in a file of the project, once the turn is over. */
  diffOf: (path: string, step: string) => (() => void) | undefined;
  /** The edits as the agent reported them, also while the turn runs. */
  patches: () => Promise<StepPatches[]>;
  /** The files before and after the turn. Empty until it is over, and outside a Git repository. */
  changes: () => Promise<TurnChange[]>;
};
/**
 * Where the host keeps what the steps below did. Absent for a turn recorded
 * elsewhere.
 */
export const TurnContext = createContext<RecordedTurn | undefined>(undefined);

/** How much of an output is kept from its end once it is twice as long. The host keeps as much. */
const kept = 64 * 1024;
function longer(before: string, value: string) {
  const text = before + value;
  if (text.length <= 2 * kept) return { text };
  const from = text.length - kept;
  return { text: text.slice(text.indexOf("\n", from) + 1 || from), cut: true };
}

/** Follows the output of a command that runs, or loads one that is longer than its step shows. */
function useOutput(step: ToolStep) {
  const { root } = useWorkspace();
  const turn = useContext(TurnContext);
  const [output, setOutput] = useState<{ text: string; cut?: boolean }>();
  const wanted = step.status === "running" || !!step.more;
  useEffect(() => {
    if (!wanted || !turn) return;
    // The step still has its start and end if the subscriber drops.
    return runtime.runCallback(
      followOutputEffect(
        { workspace: root, id: turn.id, turnId: turn.turnId, step: step.id },
        ({ value, whole, cut }) =>
          setOutput((before) =>
            whole ? { text: value, cut } : { ...before, ...longer(before?.text ?? "", value) },
          ),
      ).pipe(Effect.ignore),
    );
  }, [wanted, turn, root, step.id]);
  if (step.status === "running" || (step.more && output?.text))
    return output && { ...output, live: step.status === "running" };
  return { text: step.output ?? output?.text ?? "", cut: false, live: false };
}

function look({ inverse, ...style }: AnsiStyle): CSSProperties {
  const color = style.color ?? "var(--fg)";
  const background = style.background ?? "var(--chat-widget)";
  return {
    color: inverse ? background : style.color,
    background: inverse ? color : style.background,
    fontWeight: style.bold ? 600 : undefined,
    opacity: style.dim ? 0.7 : undefined,
    fontStyle: style.italic ? "italic" : undefined,
    textDecoration:
      [style.underline && "underline", style.strike && "line-through"].filter(Boolean).join(" ") ||
      undefined,
  };
}

/** What a command printed, in its colors. It stays at the end until the user scrolls up. */
export function CommandOutput({ step }: { step: ToolStep }) {
  const output = useOutput(step);
  const box = useRef<HTMLPreElement>(null);
  const following = useRef(true);
  const text = output?.text ?? "";
  const runs = useMemo(() => readAnsi(text), [text]);
  const height = useRef(0);
  const live = !!output?.live;
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    if (following.current) element.scrollTop = element.scrollHeight;
    // The box grows line by line. Its end stays in view unless the user scrolled away from it.
    const { top, height: tall } = element.getBoundingClientRect();
    const end = element.closest(".chat-log")?.getBoundingClientRect().bottom ?? Infinity;
    const seen = !height.current || top + height.current <= end;
    if (live && seen && tall > height.current) element.scrollIntoView({ block: "nearest" });
    height.current = tall;
    grown(element);
  }, [runs]);
  if (!text)
    return (
      <pre className="chat-output-note">
        {!output ? "Loading output…" : output.live ? "No output yet" : "No output"}
      </pre>
    );
  return (
    <>
      {output?.cut && <small className="chat-output-cut">Earlier output is not shown</small>}
      <pre
        className="chat-output"
        ref={box}
        tabIndex={0}
        role="region"
        aria-label="Command output"
        onScroll={({ currentTarget: at }) => {
          following.current = at.scrollHeight - at.clientHeight - at.scrollTop < 8;
        }}
      >
        {runs.map(({ text, style }, i) =>
          style ? (
            <span key={i} style={look(style)}>
              {text}
            </span>
          ) : (
            text
          ),
        )}
      </pre>
    </>
  );
}
