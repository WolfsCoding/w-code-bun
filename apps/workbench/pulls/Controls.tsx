import { useId, useRef, useState, type ReactNode, type CSSProperties } from "react";
import {
  Check,
  CircleCheck,
  CircleDashed,
  CircleX,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";
import { usePreferences } from "../settings/context";
import { age } from "../app/state";
import { dateTime } from "../app/time";
import type { PullLink, PullRow, Stats } from "../../../packages/pulls/model";

export function Menu({
  title,
  button,
  iconOnly,
  className = iconOnly ? "pr-icon" : undefined,
  disabled,
  children,
}: {
  disabled?: boolean;
  title: string;
  button: ReactNode;
  iconOnly?: boolean;
  className?: string;
  /** A function is told whether the menu is open, for contents that load. */
  children: ReactNode | ((open: boolean) => ReactNode);
}) {
  const id = useId();
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, show] = useState(false);
  return (
    <>
      <button
        ref={anchor}
        className={className}
        data-tip
        aria-label={title}
        disabled={disabled}
        popoverTarget={id}
      >
        {button}
      </button>
      <div
        id={id}
        popover="auto"
        className="pr-menu popup scroll"
        onToggle={(e) => {
          const shown = e.currentTarget.matches(":popover-open");
          show(shown);
          if (!shown) return;
          const rect = anchor.current!.getBoundingClientRect();
          const menu = e.currentTarget;
          menu.style.left = Math.max(8, rect.right - menu.offsetWidth) + "px";
          menu.style.top =
            Math.max(8, Math.min(innerHeight - menu.offsetHeight - 8, rect.bottom + 4)) + "px";
        }}
        onClick={(e) => {
          if ((e.target as Element).closest("button:not([type=submit],[role=combobox],[role=checkbox])"))
            e.currentTarget.hidePopover();
        }}
      >
        {typeof children === "function" ? children(open) : children}
      </div>
    </>
  );
}

export const signals: Record<string, [string, LucideIcon, string]> = {
  open: ["Open", GitPullRequest, "good"],
  closed: ["Closed", GitPullRequestClosed, "bad"],
  merged: ["Merged", GitMerge, "merged"],
  DRAFT: ["Draft", GitPullRequestDraft, ""],
  CONFLICTING: ["Conflicts", TriangleAlert, "bad"],
  APPROVED: ["Approved", CircleCheck, "good"],
  CHANGES_REQUESTED: ["Changes requested", CircleX, "bad"],
  REVIEW_REQUIRED: ["Review required", CircleDashed, ""],
  COMMENTED: ["Reviewed", Check, ""],
  DISMISSED: ["Dismissed", CircleDashed, ""],
  SUCCESS: ["Checks passed", CircleCheck, "good"],
  FAILURE: ["Checks failed", CircleX, "bad"],
  ERROR: ["Checks errored", CircleX, "bad"],
  PENDING: ["Checks pending", CircleDashed, "pending"],
  EXPECTED: ["Checks expected", CircleDashed, "pending"],
  IN_PROGRESS: ["In progress", CircleDashed, "pending"],
  QUEUED: ["Queued", CircleDashed, "pending"],
  TIMED_OUT: ["Timed out", CircleX, "bad"],
};
export function Signal({
  value,
  iconOnly = false,
  run = false,
}: {
  value: string;
  iconOnly?: boolean;
  run?: boolean;
}) {
  const [label, Icon, tone] = signals[value] ?? [
    value.replaceAll("_", " ").toLowerCase(),
    CircleDashed,
    "",
  ];
  const text = run ? label.replace(/^Checks /, "") : label;
  return (
    <span className={"pr-signal pr-" + (tone || "neutral")} data-tip aria-label={text}>
      <Icon />
      {!iconOnly && <span>{text}</span>}
    </span>
  );
}
export function Glyph({ item }: { item: Pick<PullLink, "draft" | "state"> }) {
  return <Signal value={item.draft ? "DRAFT" : item.state} iconOnly />;
}
export function Changes({ item }: { item: Partial<Stats> }) {
  if (item.additions === undefined) return null;
  return (
    <code className="pr-stats">
      <span className="pr-good">+{item.additions}</span>{" "}
      <span className="pr-bad">−{item.deletions}</span>
    </code>
  );
}
export function Labels({
  labels,
  limit = labels.length,
}: {
  labels: PullRow["labels"];
  limit?: number;
}) {
  return (
    <>
      {labels.slice(0, limit).map((label) => (
        <span
          key={label.name}
          className="clip pr-label"
          data-tip={label.name}
          style={
            {
              "--label": /^[a-f0-9]{6}$/i.test(label.color) ? "#" + label.color : "var(--muted)",
            } as CSSProperties
          }
        >
          {label.name}
        </span>
      ))}
      {labels.length > limit && "+" + (labels.length - limit)}
    </>
  );
}
export function Person({ name }: { name: string }) {
  return (
    <span className="pr-person">
      <span aria-hidden>{name[0]?.toUpperCase()}</span>
      <span className="clip">{name}</span>
    </span>
  );
}
export function Time({ date }: { date: string }) {
  const { timeFormat } = usePreferences();
  return (
    <time dateTime={date} data-tip={dateTime(date, timeFormat)}>
      {age(Date.parse(date))}
    </time>
  );
}
export function Failure({ message, retry }: { message: string; retry: () => void }) {
  return (
    <div className="pr-status" role="alert">
      {message}
      <button onClick={retry}>Retry</button>
    </div>
  );
}
