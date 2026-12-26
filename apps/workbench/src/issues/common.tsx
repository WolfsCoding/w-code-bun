import { useEffect, useRef, useState, type ReactNode } from "react";
import { CircleCheck, CircleDot, CircleSlash, RotateCw } from "@w-code/icons";
import {
  issueScope,
  type IssueLabel,
  type IssueRow,
  type IssueOptions,
  type IssueScope,
} from "@w-code/issues/types";
import { useWorkspace } from "../app/workspace";
import { SearchField } from "../ui/TextField";

// Keep successful data on retry and let only the current request publish a result.
export function useRead<T>(key: string, read: () => Promise<T>) {
  type Result = { key: string; data?: T; error?: string; busy?: string; failed?: string };
  const [result, set] = useState<Result>({ key, busy: "read" });
  const generation = useRef(0);
  async function run(load: () => Promise<T>, busy = "read") {
    const id = ++generation.current;
    set((old) => ({ key, data: key === old.key ? old.data : undefined, busy }));
    try {
      const data = await load();
      if (generation.current === id) set({ key, data });
    } catch (e) {
      if (generation.current === id)
        set((old) => ({
          ...old,
          busy: undefined,
          failed: busy,
          error: e instanceof Error ? e.message : String(e),
        }));
    }
  }
  useEffect(() => {
    void run(read);
    return () => {
      ++generation.current;
    };
  }, [key]);
  return { ...(key === result.key ? result : { key, busy: "read" }), run, refresh: () => run(read) };
}

export function Failure({ message, retry }: { message: string; retry?: () => void }) {
  return (
    <div className="is-failure row" role="alert">
      <span className="fill">{message}</span>
      {retry && (
        <button onClick={retry}>
          <RotateCw />
          Retry
        </button>
      )}
    </div>
  );
}
export function Glyph({ row }: { row: Pick<IssueRow, "state" | "stateReason"> }) {
  const open = row.state === "OPEN",
    completed = !open && (!row.stateReason || row.stateReason === "COMPLETED");
  const Icon = open ? CircleDot : completed ? CircleCheck : CircleSlash;
  const label = open ? "Open" : completed ? "Closed" : "Closed as not planned";
  return (
    <Icon
      className={open ? "is-open" : completed ? "is-complete" : "is-muted"}
      role="img"
      aria-label={label}
    />
  );
}
export function Label({ label }: { label: IssueLabel }) {
  const color = /^[0-9a-f]{6}$/i.test(label.color) ? "#" + label.color : "var(--muted)";
  return (
    <span
      className="is-label clip"
      style={{
        backgroundColor: "color-mix(in srgb," + color + " 14%,transparent)",
        borderColor: "color-mix(in srgb," + color + " 40%,transparent)",
        color: "color-mix(in srgb," + color + " 52%,var(--fg))",
      }}
      data-tip={label.name}
    >
      {label.name}
    </span>
  );
}
export function Actor({ login, compact = false }: { login: string; compact?: boolean }) {
  return (
    <span className="is-actor row" data-tip={login}>
      <span
        aria-hidden="true"
        style={{ background: "hsl(" + ((login.charCodeAt(0) * 23) % 360) + " 30% 42%)" }}
      >
        {login.slice(0, 1).toUpperCase()}
      </span>
      {!compact && login}
    </span>
  );
}
export function Pop({
  label,
  trigger,
  children,
  buttonClass = "",
  start = false,
  disabled = false,
}: {
  label: string;
  trigger: ReactNode;
  children: (close: () => void) => ReactNode;
  buttonClass?: string;
  /** Lines up with the left edge of the button. */
  start?: boolean;
  disabled?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const close = () => ref.current?.hidePopover();
  return (
    <>
      <button
        type="button"
        ref={btn}
        aria-label={label}
        data-tip
        aria-expanded={open}
        className={buttonClass}
        disabled={disabled}
        onClick={() => {
          const rect = btn.current!.getBoundingClientRect();
          const popup = ref.current!;
          const up = rect.bottom > innerHeight - 280 && rect.top > innerHeight / 2;
          Object.assign(popup.style, {
            left: Math.max(6, Math.min(innerWidth - 262, start ? rect.left : rect.right - 256)) + "px",
            top: up ? "auto" : rect.bottom + 5 + "px",
            bottom: up ? innerHeight - rect.top + 5 + "px" : "auto",
            maxHeight: Math.max(100, (up ? rect.top : innerHeight - rect.bottom) - 15) + "px",
          });
          popup.togglePopover();
        }}
      >
        {trigger}
      </button>
      <div
        ref={ref}
        popover="auto"
        className="is-pop popup"
        onToggle={(e) => setOpen(e.newState === "open")}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            close();
            btn.current?.focus();
          }
          if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
          e.preventDefault();
          const items = Array.from(
            e.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled),input"),
          );
          const i = items.indexOf(document.activeElement as HTMLElement);
          items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
        }}
      >
        {open && children(close)}
      </div>
    </>
  );
}
export function Candidates({
  scope,
  kind,
  selected,
  onPick,
}: {
  scope: IssueScope;
  kind: "labels" | "assignees";
  selected: string[];
  onPick: (value: string, options: IssueOptions) => void;
}) {
  const ws = useWorkspace();
  const [q, setQ] = useState("");
  const target = issueScope(scope);
  const { data, error, refresh } = useRead(JSON.stringify(target), () =>
    ws.call("issueOptions", target),
  );
  const labels = kind === "labels";
  const names = data ? (labels ? data.labels.map((l) => l.name) : data.assignees) : [];
  const options = Array.from(new Set([...selected, ...names])).filter((n) =>
    n.toLowerCase().includes(q.toLowerCase()),
  );
  return (
    <>
      <SearchField
        autoFocus
        aria-label={labels ? "Search labels" : "Search people"}
        placeholder={labels ? "Search labels" : "Search people"}
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      {error ? (
        <Failure message={error} retry={refresh} />
      ) : !data ? (
        <p>Loading…</p>
      ) : (
        <>
          {options.map((name) => {
            const label = labels && data.labels.find((l) => l.name === name);
            return (
              <button
                key={name}
                aria-pressed={selected.includes(name)}
                onClick={() => onPick(name, data)}
              >
                {label ? <Label label={label} /> : name}
              </button>
            );
          })}
          {!options.length && <p>No {labels ? "labels" : "people"} found</p>}
          {(labels ? data.moreLabels : data.moreAssignees) && (
            <p>More {labels ? "labels" : "people"} exist than are listed here.</p>
          )}
        </>
      )}
    </>
  );
}
