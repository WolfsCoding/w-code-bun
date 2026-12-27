// Follows T3 Code's ThreadDetailsCard: a card beside the conversation, where there is room for it.
import { type DetailId, type DetailLayout } from "@w-code/preferences";
import { isDecided } from "@w-code/policy";
import { usePolicy } from "../policy/Managed";
import { usePreferences } from "../settings/context";

import { call } from "../app/api";
import { formatBytes } from "@w-code/diagnostics";
import { DetailMenu, moveDetail } from "./DetailOptions";
import { useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { ChevronDown } from "@w-code/icons";
import { ActionMenu, type MenuItem } from "../ui/popover";
import { alternateClick } from "./sideChats";
import "./threads.css";

export type ThreadDetail = {
  id: DetailId;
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
const ROOM = 288;

/** Whether the card fits between the conversation and the edge of the pane. */
export function useDetailsRoom(lane: HTMLElement | null) {
  const [room, setRoom] = useState(false);
  useLayoutEffect(() => {
    if (!lane) return;
    const pane = lane.parentElement!;
    const measure = () => setRoom((pane.clientWidth - lane.offsetWidth) / 2 >= ROOM);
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
    rows.map(({ label, hint, icon, run, alternate, more }, index) => ({
      label: more?.label ?? label,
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
}: {
  sections: ThreadDetail[][];
  save?: (value: DetailLayout) => void;
}) {
  const { threadDetails: layout } = usePreferences();
  const policy = usePolicy();
  const editable = !!save && !isDecided(policy, "threadDetails");
  const [menu, open] = useState<{ x: number; y: number }>();
  const [from, drag] = useState<DetailId>();
  const [over, aim] = useState<DetailId>();
  const groups = detailSections(sections, layout);
  if (!groups.length && !menu) return null;
  return (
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
      {groups.map((rows) => (
        <div key={rows[0].id}>
          {rows.map((detail, row) => (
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
              <DetailRow {...detail} />
            </div>
          ))}
        </div>
      ))}
      {menu && editable && (
        <DetailMenu layout={layout} save={save} anchor={menu} close={() => open(undefined)} />
      )}
    </aside>
  );
}

function DetailRow({ label, note, hint, icon, run, alternate, picks, more }: ThreadDetail) {
  const [menu, open] = useState<{ anchor: HTMLElement; keyboard: boolean }>();
  return (
    <div className="th-detail">
      <button
        aria-haspopup={picks ? "dialog" : undefined}
        onClick={(e) => (alternate && alternateClick(e) ? alternate() : run(e.currentTarget))}
        onAuxClick={(e) => {
          if (e.button === 1) alternate?.();
        }}
      >
        {icon}
        <span className="clip">{label}</span>
        {note && <small className="clip">{note}</small>}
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
