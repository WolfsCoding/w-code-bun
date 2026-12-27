// Follows T3 Code's ThreadDetailsCard: a card beside the conversation, where there is room for it.
import { type DetailId, type DetailLayout } from "@w-code/preferences";
import { isDecided } from "@w-code/policy";
import { usePolicy } from "../policy/Managed";
import { usePreferences } from "../settings/context";

import { call } from "../app/api";
import { formatBytes } from "@w-code/diagnostics";
import { DetailMenu, moveDetail } from "./DetailOptions";
import { useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, SlidersHorizontal } from "@w-code/icons";
import { ActionMenu, Popover, type MenuItem } from "../ui/popover";
import { ThreadRelationships, type Relationship } from "./ThreadRelationships";
import { ThreadServers, useThreadServers } from "./ThreadServers";
import type { Repo } from "@w-code/contracts";
import { tipCards } from "../ui/Tooltip";
import { alternateClick } from "./sideChats";
import "./threads.css";

export type ThreadDetail = {
  id: DetailId;
  relationship?: Relationship;
  openServer?: (url: string) => void;
  lines?: Repo["lines"];
  label: string;
  /** Muted, right after the label. */
  note?: string;
  /** At the end of the row. */
  hint?: ReactNode;
  icon: ReactNode;
  /** The anchor is what was clicked. */
  run: (anchor?: HTMLElement) => void;
  alternate?: () => void;
  /** Whether it lets the user pick something else for the row. */
  picks?: boolean;
  /** More choices, behind an arrow of their own. They include what `run` does. */
  more?: { label: string; items: MenuItem[]; opened?: () => void };
};

/** The card's width, with a gap on each side. */
const ROOM = 304;

/** Whether the card fits between the conversation and the edge of the pane. */
export function useDetailsRoom(lane: HTMLElement | null) {
  const [room, setRoom] = useState(false);
  useLayoutEffect(() => {
    if (!lane) return;
    const pane = lane.parentElement!;
    const measure = () => {
      lane.style.setProperty("--details-height", pane.clientHeight - 80 + "px");
      setRoom((pane.clientWidth - lane.offsetWidth) / 2 >= ROOM && pane.clientHeight >= 240);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(pane);
    observer.observe(lane);
    return () => observer.disconnect();
  }, [lane]);
  return room;
}

/** The same rows for a menu. */
export const detailItems = (sections: ThreadDetail[][], anchor?: HTMLElement): MenuItem[] =>
  sections.flatMap((rows) =>
    rows.map(({ label, note, hint, icon, run, alternate, more }, index) => ({
      label: more?.label ?? (note ? label + " " + note : label),
      ...{ hint, icon },
      separatorBefore: !index,
      children: more?.items,
      action: () => run(anchor),
      alternate,
    })),
  );

export function MachineLoad() {
  const [load, setLoad] = useState("");
  useEffect(() => {
    let active = true;
    const poll = () =>
      void call("resourceHistory").then(
        (history) => {
          const sample = history.at(-1);
          if (active && sample) setLoad(Math.round(sample.cpu) + "% · " + formatBytes(sample.memory));
        },
        () => {},
      );
    poll();
    const timer = setInterval(poll, 15000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);
  return <>{load}</>;
}

export function detailSections(sections: ThreadDetail[][], layout: DetailLayout) {
  const grouped: ThreadDetail[][] = [];
  let previous: ThreadDetail[] | undefined;
  for (const id of layout.order) {
    if (layout.hidden.includes(id)) continue;
    const section = sections.find((rows) => rows.some((row) => row.id === id));
    if (!section) continue;
    if (section !== previous) grouped.push([]);
    grouped.at(-1)!.push(...section.filter((row) => row.id === id));
    previous = section;
  }
  return grouped;
}

export function ThreadDetails({
  sections,
  save,
  lane,
  hidden,
  toggleInline,
  agentsOpen,
  toggleAgents,
}: {
  sections: () => ThreadDetail[][];
  save?: (value: DetailLayout) => void;
  lane: HTMLElement | null;
  hidden?: boolean;
  toggleInline: () => void;
  agentsOpen: boolean;
  toggleAgents?: () => void;
}) {
  const { threadDetails: layout } = usePreferences();
  const policy = usePolicy();
  const editable = !!save && !isDecided(policy, "threadDetails");
  const [menu, open] = useState<{ x: number; y: number }>();
  const [from, drag] = useState<DetailId>();
  const [over, aim] = useState<DetailId>();
  const [anchor, setAnchor] = useState<HTMLElement>();
  const close = () => {
    setAnchor(undefined);
    open(undefined);
  };
  useLayoutEffect(() => {
    if (!lane || !anchor) return;
    if (hidden) toggleInline();
    close();
  }, [lane, anchor, hidden, toggleInline]);
  const shown = lane ? !hidden : !!anchor;
  const servers = useThreadServers(shown && !layout.hidden.includes("servers"));
  const groups = shown
    ? detailSections(sections(), layout).filter(([first]) => !first.openServer || servers.length)
    : [];
  if (!editable && layout.hidden.length === layout.order.length) return null;
  const card = (
    <aside
      className="popup th-details scroll"
      aria-label="Thread details"
      onContextMenu={(e) => {
        if (!editable) return;
        e.preventDefault();
        e.stopPropagation();
        open({ x: e.clientX, y: e.clientY });
      }}
    >
      {!groups.length && editable && (
        <div>
          <div className="th-detail">
            <button
              onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                open({ x: rect.right, y: rect.bottom });
              }}
            >
              <SlidersHorizontal />
              Choose what to show
            </button>
          </div>
        </div>
      )}
      {groups.map((rows) => (
        <div key={rows[0].id}>
          {(rows[0].relationship ? [rows[0]] : rows).map((detail, row) => (
            <div
              key={row}
              draggable={editable}
              data-target={over === detail.id || undefined}
              onDragStart={(e) => {
                drag(detail.id);
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", detail.label);
              }}
              onDragOver={(e) => {
                if (from && from !== detail.id) {
                  e.preventDefault();
                  aim(detail.id);
                }
              }}
              onDragEnd={() => {
                drag(undefined);
                aim(undefined);
              }}
              onDrop={(e) => {
                if (!from || !editable) return;
                e.preventDefault();
                e.stopPropagation();
                save(moveDetail(layout, from, detail.id));
                drag(undefined);
                aim(undefined);
              }}
            >
              {detail.openServer ? (
                <ThreadServers servers={servers} open={detail.openServer} close={anchor && close} />
              ) : detail.relationship ? (
                <ThreadRelationships
                  rows={rows}
                  panel={agentsOpen}
                  toggle={toggleAgents}
                  close={anchor && close}
                />
              ) : (
                <DetailRow {...detail} anchor={anchor} close={anchor && close} />
              )}
            </div>
          ))}
        </div>
      ))}
      {menu && editable && (
        <DetailMenu layout={layout} save={save} anchor={menu} close={() => open(undefined)} />
      )}
    </aside>
  );
  return (
    <>
      <button
        className="th-details-toggle"
        aria-label="Toggle thread details panel"
        data-tip="Toggle thread details"
        aria-pressed={shown}
        aria-haspopup={lane ? undefined : "dialog"}
        aria-expanded={lane ? undefined : shown}
        onClick={(e) => (lane ? toggleInline() : anchor ? close() : setAnchor(e.currentTarget))}
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
        >
          <rect x="3" y="3" width="18" height="18" rx="3" />
          <path d="M8 8h8M8 12h8M8 16h8" />
        </svg>
      </button>
      {lane
        ? shown && createPortal(card, lane)
        : anchor && (
            <Popover
              label="Thread details"
              anchor={anchor}
              align="end"
              className="th-details-popup"
              onClose={close}
            >
              {card}
            </Popover>
          )}
    </>
  );
}

const kinds = { code: "Code", tests: "Tests", mocks: "Mocks", generated: "Generated", docs: "Docs" };

function ChangeBreakdownGrid({ lines }: { lines: NonNullable<Repo["lines"]> }) {
  const counts = (name: string, { added, removed }: { added: number; removed: number }) => (
    <div key={name}>
      <span>{name}</span>
      <span>+{added.toLocaleString()}</span>
      <span>−{removed.toLocaleString()}</span>
    </div>
  );
  return (
    <div className="th-breakdown">
      {(Object.keys(kinds) as (keyof typeof kinds)[]).map((kind) => {
        const bucket = lines.breakdown?.[kind];
        return bucket && (bucket.added || bucket.removed) ? counts(kinds[kind], bucket) : null;
      })}
      {counts("Total", lines)}
    </div>
  );
}

function DetailRow({
  id,
  label,
  note,
  hint,
  lines,
  icon,
  run,
  alternate,
  picks,
  more,
  anchor,
  close,
}: ThreadDetail & {
  anchor?: HTMLElement;
  close?: () => void;
}) {
  const [menu, open] = useState<{ anchor: HTMLElement; keyboard: boolean }>();
  return (
    <div className="th-detail" data-detail={id}>
      <button
        data-tip={lines?.breakdown ? JSON.stringify(lines.breakdown) : undefined}
        ref={(node) => {
          if (node && lines?.breakdown) tipCards.set(node, <ChangeBreakdownGrid lines={lines} />);
        }}
        aria-haspopup={picks ? "dialog" : undefined}
        onClick={(e) => {
          close?.();
          if (alternate && alternateClick(e)) alternate();
          else run(anchor ?? e.currentTarget);
        }}
        onAuxClick={(e) => {
          if (e.button === 1) alternate?.();
        }}
      >
        {icon}
        <span className="clip">{label}</span>
        {note && (
          <small className="clip" dir="ltr" data-tip={lines?.baseRef ? note : undefined}>
            {note}
          </small>
        )}
        {hint && <span className="th-detail-hint">{hint}</span>}
        {picks && <ChevronDown />}
      </button>
      {more && (
        <button
          aria-label={more.label}
          aria-haspopup="menu"
          aria-expanded={!!menu}
          onClick={(e) => {
            if (!menu) more.opened?.();
            open(
              menu ? undefined : { anchor: e.currentTarget.parentElement!, keyboard: e.detail === 0 },
            );
          }}
        >
          <ChevronDown />
        </button>
      )}
      {more && menu && (
        <ActionMenu
          {...menu}
          label={more.label}
          align="end"
          className="th-detail-menu"
          onClose={() => open(undefined)}
          items={more.items}
        />
      )}
    </div>
  );
}
