import { useState, type MouseEvent, type DragEvent } from "react";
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
  GitPullRequest,
  History,
  LoaderCircle,
  Pin,
  Server,
  ShieldAlert,
  SquarePen,
} from "lucide-react";
import { snoozeForever } from "../../../packages/preferences/snooze";
import type { Project } from "../../../packages/protocol";
import { accountLabel, useAccounts } from "../agents/accounts";
import { ProjectIcon } from "../projects/ProjectIcon";
import { age } from "../app/state";
import { clock, dateTime, type TimeFormat } from "../app/time";
import { marked } from "../ui/dialogs";
import { linkedPull, type Row } from "./model";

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
  /** Whether the line with the environment, pull request and agent shows. */
  details: boolean;
  timeFormat?: TimeFormat;
  now: number;
  renaming: boolean;
  rename: (title?: string) => void;
  open: (e: MouseEvent) => void;
  options: (e: MouseEvent, snooze?: boolean) => void;
  action: (action: "Settled" | "Active" | "Archived" | "Wake") => void;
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
  const pr = linkedPull(t);
  const origin =
    t.agent === "delegate"
      ? "Subagent" + (p.parent ? " of " + p.parent : "")
      : t.agent
        ? "Started by an agent"
        : p.parent && "Fork of " + p.parent;
  const subject = (
    <span className={"subject tb-title clip" + (p.titling ? " titling" : "")}>{t.title}</span>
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
            name + " · " + provider + (t.model ? " · " + t.model : ""),
            origin,
            t.scheduled !== undefined && "Started by the scheduled task “" + t.scheduled + "”",
            dateTime(t.updated, timeFormat),
          ]
            .filter(Boolean)
            .join("\n")}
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
          <span className="meta tb-heading row">
            {compact ? (
              subject
            ) : (
              <>
                <ProjectIcon project={project} />
                {t.pinned && <Pin aria-label="Pinned" />}
                <span className="clip">{name}</span>
              </>
            )}
            {t.agent ? <Bot aria-label={origin} /> : p.parent && <GitFork aria-label="Fork" />}
            {t.scheduled !== undefined && <CalendarClock aria-label="Started by a schedule" />}
            {draft && <SquarePen aria-label="Unsent draft" className="tb-draft-icon" />}
            <Time {...{ row, now, timeFormat }} />
          </span>
          {!compact && subject}
          {row.hit && <span className="tb-excerpt">{marked(row.hit.excerpt, row.hit.spans)}</span>}
          {p.details && (
            <span className="tb-environment row">
              <Server aria-label="Local environment" />
              <span className="clip">Local</span>
              <span className="fill" />
              {pr && (
                <span className="row tb-pr">
                  <GitPullRequest />#{pr.number}
                </span>
              )}
              <img alt={provider} draggable={false} src={"/" + t.provider + ".svg"} />
            </span>
          )}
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
              <button data-tip aria-label="Un-settle Thread" onClick={() => p.action("Active")}>
                <History />
              </button>
            </>
          ) : section === "Snoozed" ? (
            <button data-tip aria-label="Wake Thread" onClick={() => p.action("Wake")}>
              <Bell />
            </button>
          ) : (
            <>
              <button data-tip aria-label="Snooze Thread" onClick={(e) => p.options(e, true)}>
                <Clock />
              </button>
              <button data-tip="Settle Thread" onClick={() => p.action("Settled")}>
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
