import {
  Fragment,
  useState,
  type DragEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import {
  Archive,
  Bell,
  Bot,
  CalendarClock,
  Check,
  CircleAlert,
  CircleCheck,
  Clock,
  createLucideIcon,
  GitFork,
  History,
  LoaderCircle,
  Pin,
  ShieldAlert,
  SquarePen,
} from "lucide-react";
import {
  completeRowLayout,
  shownRowLines,
  type RowItem,
  type RowLayout,
} from "../../../packages/preferences/rowLayout";
import { snoozeForever } from "../../../packages/preferences/snooze";
import type { Project } from "../../../packages/protocol";
import { accountLabel, useAccounts } from "../agents/accounts";
import { age } from "../app/state";
import { clock, type TimeFormat } from "../app/time";
import { tipCards } from "../ui/Tooltip";
import { marked } from "../ui/dialogs";
import type { Row } from "./model";
import { rowItems, ThreadCard, type RowFacts, type RowLinks } from "./RowItems";
import type { SweepAction } from "./useSweep";

// W Code's question glyph from wc-threads/src/navigation.ts. See licenses/code-oss.txt.
const InputIcon = createLucideIcon("ThreadInput", [
  [
    "path",
    { d: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM9 9a3 3 0 1 1 4 3l-1 2m0 3v.1", key: "input" },
  ],
]);

export const statuses = {
  "Setting up": LoaderCircle,
  Working: LoaderCircle,
  Waiting: Clock,
  Approval: ShieldAlert,
  Input: InputIcon,
  Done: CircleCheck,
  Failed: CircleAlert,
  Limited: CircleAlert,
  Woke: Bell,
};
type Props = {
  row: Row;
  /** The thread's project. */
  project: Pick<Project, "id" | "name" | "icon">;
  parent?: string;
  current: boolean;
  selected: boolean;
  compact: boolean;
  /** Whether the bottom line shows. */
  details: boolean;
  layout: RowLayout;
  facts: RowFacts;
  links: RowLinks;
  timeFormat?: TimeFormat;
  now: number;
  renaming: boolean;
  rename: (title?: string) => void;
  open: (e: MouseEvent) => void;
  options: (e: MouseEvent, snooze?: boolean) => void;
  action: (action: "Settled" | "Active" | "Archived" | "Wake") => void;
  /** The button is pressed. Dragged on, it does the same to the rows it passes. */
  sweep: (e: PointerEvent<HTMLElement>, action: SweepAction) => void;
  drag: (e: DragEvent) => void;
  over: (e: DragEvent) => void;
  drop: (e: DragEvent) => void;
  marker?: string;
  busy: boolean;
  /** Whether a model is writing the title. */
  titling?: boolean;
};
function Time({ row, now, timeFormat }: Pick<Props, "row" | "now" | "timeFormat">) {
  const { label, time, section } = row;
  const Icon = label && statuses[label];
  if (Icon) {
    const working = Icon === LoaderCircle;
    const seconds = Math.max(0, Math.floor((now - time) / 1000));
    return (
      <span className="tb-time" data-status={label}>
        <Icon className={working ? "tb-spin" : ""} />
        {label}
        {working && " " + (seconds < 60 ? seconds + "s" : age(time))}
      </span>
    );
  }
  return (
    <span className="tb-time">{section === "Snoozed" ? wake(time, now, timeFormat) : age(time)}</span>
  );
}
function wake(time: number, now: number, timeFormat?: TimeFormat) {
  if (time >= snoozeForever) return "Until woken";
  const at = new Date(time);
  // A weekday alone is ambiguous from a week on.
  if (time - now >= 6 * 86400000)
    return at.toLocaleDateString([], {
      month: "short",
      day: "numeric",
      year: at.getFullYear() === new Date(now).getFullYear() ? undefined : "numeric",
    });
  return clock(time, timeFormat, {
    weekday: new Date(now).toDateString() === at.toDateString() ? undefined : "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function ThreadRow(p: Props) {
  const { row, project, compact, current, selected, now, busy, timeFormat } = p;
  const { name } = project;
  const { thread: t, section } = row;
  const [title, edit] = useState("");
  const draft = !!t.draft.trim() && !current;
  const provider = accountLabel(useAccounts(), t);
  const origin =
    t.agent === "delegate"
      ? "Subagent" + (p.parent ? " of " + p.parent : "")
      : t.agent
        ? "Started by an agent"
        : p.parent && "Fork of " + p.parent;
  const { facts } = p;
  const shown = { thread: t, project, provider, facts };
  const items: Partial<Record<RowItem, ReactNode>> = {
    ...rowItems(shown, p.links),
    title: <span className={"subject tb-title clip" + (p.titling ? " titling" : "")}>{t.title}</span>,
    time: <Time {...{ row, now, timeFormat }} />,
  };
  const layout = completeRowLayout(p.layout);
  // A hidden time still leaves the thread's status, which needs the user.
  if (row.label && layout.hidden.includes("time")) layout.top.push("time");
  const inHeading = ["title", "time", "projectIcon", "projectName"];
  const lines: { key: string; items: RowItem[] }[] = compact
    ? [
        { key: "top", items: ["title", "time"] },
        ...(p.details
          ? [{ key: "bottom", items: layout.bottom.filter((item) => !inHeading.includes(item)) }]
          : []),
      ]
    : shownRowLines(layout, (item) => !!items[item]).map(({ line, items }) => ({ key: line, items }));
  const home = lines.some((line) => line.items.includes("projectName")) ? "projectName" : "title";
  const markers = (
    <>
      {home === "title" && !compact && t.pinned && <Pin aria-label="Pinned" />}
      {t.agent ? <Bot aria-label={origin} /> : p.parent && <GitFork aria-label="Fork" />}
      {t.scheduled !== undefined && <CalendarClock aria-label="Started by a schedule" />}
      {draft && <SquarePen aria-label="Unsent draft" className="tb-draft-icon" />}
    </>
  );
  return (
    <div
      className={
        "thread tb-row" +
        (current ? " current" : "") +
        (selected ? " tb-selected" : "") +
        (draft ? " tb-draft" : "") +
        (row.nested ? " tb-nested" : "") +
        (!row.label || busy ? " tb-recede" : "")
      }
      data-thread={t.id}
      data-section={section}
      data-drop={p.marker}
      onContextMenu={(e) => p.options(e)}
      onDragOver={p.over}
      onDrop={p.drop}
    >
      {p.renaming ? (
        <input
          className="tb-rename"
          aria-label="Thread title"
          defaultValue={t.title}
          autoFocus
          onFocus={(e) => {
            edit(t.title);
            e.target.select();
          }}
          onChange={(e) => edit(e.target.value)}
          onBlur={() => p.rename()}
          onKeyDown={(e) => {
            if (e.key === "Escape") p.rename();
            if (e.key === "Enter" && title.trim()) p.rename(title.trim());
          }}
        />
      ) : (
        <button
          className="tb-open"
          aria-current={current ? "page" : undefined}
          aria-pressed={selected}
          aria-label={t.title}
          aria-busy={p.titling}
          aria-description={[
            name,
            provider,
            t.model,
            row.label,
            origin,
            t.scheduled !== undefined && "Started by a schedule",
            p.titling && "Writing a title",
            row.hit?.excerpt,
          ]
            .filter(Boolean)
            .join(", ")}
          data-tip={[
            t.title,
            name,
            provider,
            t.model,
            origin,
            ...Object.values(facts),
            t.updated,
          ].join()}
          ref={(node) => {
            if (!node) return;
            const failed = row.label === "Failed" || row.label === "Limited";
            tipCards.set(node, <ThreadCard {...shown} {...{ origin, failed, timeFormat }} />);
          }}
          onClick={p.open}
          draggable={!busy && !t.archivedAt}
          onDragStart={p.drag}
          onKeyDown={(e) => {
            if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
              e.preventDefault();
              e.currentTarget.dispatchEvent(
                new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
              );
            }
          }}
        >
          {lines.map((line, i) => (
            <span
              key={line.key}
              className={
                "row " +
                (!i ? "meta tb-heading" : line.items.includes("title") ? "" : "tb-environment") +
                (!compact && line.items.includes("title") ? " tb-titled" : "")
              }
            >
              {line.items.map((item, at) => (
                <Fragment key={at}>
                  {item === home && home === "projectName" && t.pinned && <Pin aria-label="Pinned" />}
                  {item === "spacer" ? <span className="fill" /> : items[item]}
                  {item === home && markers}
                </Fragment>
              ))}
            </span>
          ))}
          {row.hit && <span className="tb-excerpt">{marked(row.hit.excerpt, row.hit.spans)}</span>}
        </button>
      )}
      {/* A nested thread is in its parent's section, so only the parent can leave it. */}
      {!p.renaming && !busy && !(row.nested && ["Snoozed", "Settled", "Archived"].includes(section)) && (
        <div className="tb-tools">
          {section === "Archived" ? (
            <button data-tip aria-label="Restore Thread" onClick={() => p.action("Active")}>
              <History />
            </button>
          ) : section === "Settled" ? (
            <>
              {!current && (
                <button data-tip aria-label="Archive Thread" onClick={() => p.action("Archived")}>
                  <Archive />
                </button>
              )}
              <button
                data-tip
                aria-label="Un-settle Thread"
                onPointerDown={(e) => p.sweep(e, "Active")}
                onClick={() => p.action("Active")}
              >
                <History />
              </button>
            </>
          ) : section === "Snoozed" ? (
            <button
              data-tip
              aria-label="Wake Thread"
              onPointerDown={(e) => p.sweep(e, "Wake")}
              onClick={() => p.action("Wake")}
            >
              <Bell />
            </button>
          ) : (
            <>
              <button data-tip aria-label="Snooze Thread" onClick={(e) => p.options(e, true)}>
                <Clock />
              </button>
              <button
                data-tip="Settle Thread"
                onPointerDown={(e) => p.sweep(e, "Settled")}
                onClick={() => p.action("Settled")}
              >
                <Check />
                <span>Settle</span>
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
