// The lines, states and actions of a row follow T3 Code's SidebarThreadRow. See licenses/t3code.txt.
import {
  Fragment,
  useEffect,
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
  CircleHelp,
  Clock,
  GitFork,
  History,
  LoaderCircle,
  Pin,
  PinOff,
  ShieldAlert,
  SquarePen,
  X,
} from "@w-code/icons";
import {
  completeRowLayout,
  shownRowLines,
  type RowItem,
  type RowLayout,
} from "@w-code/preferences/rowLayout";
import { snoozeForever } from "@w-code/preferences/snooze";
import type { Project } from "@w-code/contracts";
import { accountLabel, useAccounts } from "../agents/accounts";
import { age, hasDraft } from "../app/state";
import { clock, type TimeFormat } from "../app/time";
import { tipCards } from "../ui/Tooltip";
import { marked } from "../ui/dialogs";
import type { Row } from "./model";
import { rowItems, ThreadCard, type RowFacts, type RowLinks } from "./RowItems";
import type { SweepAction } from "./useSweep";

export const statuses = {
  "Setting up": LoaderCircle,
  Working: LoaderCircle,
  Waiting: Clock,
  Approval: ShieldAlert,
  Input: CircleHelp,
  Done: CircleCheck,
  Failed: CircleAlert,
  Limited: CircleAlert,
  Woke: Bell,
};
/**
 * A card has the lines of the row layout. The others start with the title: a slim row for what is
 * set aside, a folder row below the project it does not have to name, on one line or two, and an
 * outline row below the heading of its group.
 */
export type RowVariant = "card" | "slim" | "folder" | "folder-lines" | "outline";
type Props = {
  row: Row;
  /** The thread's project. */
  project: Pick<Project, "id" | "name" | "icon">;
  parent?: string;
  current: boolean;
  selected: boolean;
  variant: RowVariant;
  compact?: boolean;
  layout: RowLayout;
  facts: RowFacts;
  links: RowLinks;
  timeFormat?: TimeFormat;
  now: number;
  renaming: boolean;
  rename: (title?: string) => void;
  open: (e: MouseEvent) => void;
  options: (e: MouseEvent, snooze?: boolean) => void;
  action: (action: "Settled" | "Active" | "Wake") => void;
  archive?: () => void;
  confirmArchive?: boolean;
  /** Empties the message box. */
  discard: () => void;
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
function Time({
  row,
  now,
  timeFormat,
  variant,
  busy,
}: Pick<Props, "row" | "now" | "timeFormat" | "variant" | "busy">) {
  const { time, section } = row;
  // What is set aside was seen, so its time says more than how it ended.
  const label = variant !== "slim" || busy || row.label === "Woke" ? row.label : "";
  const Icon = label && statuses[label];
  if (Icon) {
    const working = Icon === LoaderCircle;
    const seconds = Math.max(0, Math.floor((now - time) / 1000));
    const icon = <Icon className={working ? "tb-spin" : ""} />;
    if (variant === "outline")
      return (
        <span className="tb-time" data-status={label} role="img" aria-label={label}>
          {icon}
        </span>
      );
    return (
      <span className="tb-time" data-status={label}>
        {icon}
        {label}
        {working && " " + (seconds < 60 ? seconds + "s" : age(time))}
      </span>
    );
  }
  if (section === "Snoozed")
    return (
      <span className="tb-time tb-wake">
        <Clock />
        {wake(time, now, timeFormat)}
      </span>
    );
  return variant === "outline" ? null : <span className="tb-time">{age(time)}</span>;
}
function wake(time: number, now: number, timeFormat?: TimeFormat) {
  if (time >= snoozeForever) return "Until woken";
  const at = new Date(time);
  // A weekday alone is ambiguous from a week on.
  if (time - now >= 6 * 86400000)
    return at.toLocaleDateString("en-US", {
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

function linesOf(variant: RowVariant, layout: RowLayout, filled: (item: RowItem) => boolean) {
  if (variant === "card") return shownRowLines(layout, filled);
  const icon = variant === "folder" || variant === "folder-lines" ? [] : (["projectIcon"] as const);
  const shows = (item: RowItem) => !layout.hidden.includes(item);
  if (variant === "slim" || variant === "folder") {
    const items = [...icon, "title", "terminals", "issues"] as const;
    return [{ line: "top" as const, items: [...items.filter(shows), "time" as const] }];
  }
  const fits = (item: RowItem) => !["projectIcon", "projectName", "title", "time"].includes(item);
  const all = [layout.top, layout.middle, layout.bottom];
  const beside = all.find((line) => line.includes("title"))!;
  const below = all.flatMap((line) => (line === beside ? [] : line.filter(fits)));
  return shownRowLines(
    {
      top: [
        ...icon.filter(shows),
        "title",
        ...beside.filter((item) => item !== "spacer" && fits(item)),
        "time",
      ],
      middle: [],
      // Lines joined into one keep a spacer only where it separates two items.
      bottom: below.filter(
        (item, i) => item !== "spacer" || (i > 0 && i < below.length - 1 && below[i - 1] !== "spacer"),
      ),
      hidden: [],
    },
    filled,
  );
}

function ArchiveButton({ confirm, archive }: { confirm?: boolean; archive: () => void }) {
  const [armed, arm] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const timer = setTimeout(() => arm(false), 3000);
    return () => clearTimeout(timer);
  }, [armed]);
  return (
    <button
      data-tip
      data-tip-side="right"
      aria-label={armed ? "Confirm archive" : "Archive Thread"}
      onBlur={() => arm(false)}
      onPointerLeave={() => arm(false)}
      onKeyDown={(e) => {
        if (e.key === "Escape") arm(false);
        if (e.repeat && e.key === "Enter") e.preventDefault();
      }}
      onClick={() => (confirm && !armed ? arm(true) : archive())}
    >
      {armed ? <Check /> : <Archive />}
    </button>
  );
}

export function ThreadRow(p: Props) {
  const { row, project, variant, current, selected, now, busy, timeFormat } = p;
  const { name } = project;
  const { thread: t, section } = row;
  /** What was typed for the title, which the agent can change meanwhile. */
  const [title, edit] = useState<string>();
  const card = variant === "card";
  const draft = hasDraft(t) && !current;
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
    ...rowItems(shown, p.links, p.layout),
    title: (
      <span
        className={
          "subject tb-title clip" +
          (p.layout.wrapTitle ? " tb-wrap" : "") +
          (p.titling ? " titling" : "")
        }
      >
        {t.title}
      </span>
    ),
    time:
      draft && !row.label && section === "Active" && variant !== "outline" ? (
        <span className="tb-time" data-status="Draft">
          Draft
        </span>
      ) : (
        <Time {...{ row, now, timeFormat, variant, busy }} />
      ),
  };
  const layout = completeRowLayout(p.layout);
  // A hidden time still leaves the thread's status, which needs the user.
  if (row.label && layout.hidden.includes("time")) layout.top.push("time");
  const lines = linesOf(variant, layout, (item) => !!items[item]);
  const home = lines.some((line) => line.items.includes("projectName")) ? "projectName" : "title";
  const pin = t.pinned && (
    <span
      className="tb-unpin"
      data-tip="Unpin Thread"
      onClick={(e) => {
        e.stopPropagation();
        p.action("Active");
      }}
    >
      <Pin aria-label="Pinned" />
      <PinOff />
    </span>
  );
  const markers = (
    <>
      {t.agent ? <Bot aria-label={origin} /> : p.parent && <GitFork aria-label="Fork" />}
      {t.scheduled !== undefined && <CalendarClock aria-label="Started by a schedule" />}
      {!card && pin}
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
      data-variant={variant}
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
            edit(undefined);
            e.target.select();
          }}
          onChange={(e) => edit(e.target.value)}
          onBlur={() => p.rename(title?.trim())}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Escape") p.rename();
            if (e.key === "Enter" && title?.trim() !== "") p.rename(title?.trim());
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
          data-tip={[t.title, name, provider, t.model, origin, ...Object.values(facts)].join()}
          ref={(node) => {
            if (!node) return;
            const failed = row.label === "Failed" || row.label === "Limited" ? row.label : undefined;
            tipCards.set(node, <ThreadCard {...shown} {...{ origin, failed }} />);
          }}
          onClick={p.open}
          onAuxClick={(e) => {
            if (e.button === 1 && t.agent === "delegate") p.open(e);
          }}
          draggable={!busy}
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
          {lines.map(({ line, items: placed }, i) => (
            <span
              key={line}
              className={
                "row " +
                (!i ? "meta tb-heading" : placed.includes("title") ? "" : "tb-environment") +
                (card && placed.includes("title") ? " tb-titled" : "")
              }
            >
              {!i && draft && (
                <span className="tb-draft-icon" data-tip="Unsent draft">
                  <SquarePen aria-label="Unsent draft" />
                </span>
              )}
              {!i && card && placed[0] !== "projectIcon" && pin}
              {placed.map((item, at) => (
                <Fragment key={at}>
                  {item === "spacer" ? <span className="fill" /> : items[item]}
                  {!i && !at && card && item === "projectIcon" && pin}
                  {item === home && markers}
                </Fragment>
              ))}
            </span>
          ))}
          {p.compact && card && t.active && !row.hit && (
            <span className="row tb-environment">
              <span className="clip">{t.active}</span>
              <span className="fill" />
              {t.tabs.length > 1 && <span>{t.tabs.length} tabs</span>}
            </span>
          )}
          {row.hit && <span className="tb-excerpt">{marked(row.hit.excerpt, row.hit.spans)}</span>}
        </button>
      )}
      {/* A nested thread is in its parent's section, so only the parent can leave it. */}
      {!p.renaming && !busy && !(row.nested && ["Snoozed", "Settled"].includes(section)) && (
        <div className="tb-tools">
          {section === "Settled" ? (
            <>
              {p.archive && <ArchiveButton confirm={p.confirmArchive} archive={p.archive} />}
              <button
                data-tip
                data-tip-side="right"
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
              data-tip-side="right"
              aria-label="Wake Thread"
              onPointerDown={(e) => p.sweep(e, "Wake")}
              onClick={() => p.action("Wake")}
            >
              <Bell />
            </button>
          ) : (
            <>
              {draft && card && (
                <button data-tip aria-label="Discard Draft" onClick={p.discard}>
                  <X />
                </button>
              )}
              <button data-tip aria-label="Snooze Thread" onClick={(e) => p.options(e, true)}>
                <Clock />
              </button>
              <button
                data-tip
                data-tip-side="right"
                aria-label="Settle Thread"
                onPointerDown={(e) => p.sweep(e, "Settled")}
                onClick={() => p.action("Settled")}
              >
                <Check />
                {card && <span>Settle</span>}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
