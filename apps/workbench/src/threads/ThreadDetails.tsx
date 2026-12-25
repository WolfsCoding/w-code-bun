// Follows T3 Code's ThreadDetailsCard: a card beside the conversation, where there is room for it.
import { useLayoutEffect, useState, type ReactNode } from "react";
import { ChevronDown } from "@w-code/icons";
import { ActionMenu, type MenuItem } from "../ui/popover";
import "./threads.css";

export type ThreadDetail = {
  label: string;
  /** Muted, right after the label. */
  note?: string;
  /** At the end of the row. */
  hint?: ReactNode;
  icon: ReactNode;
  /** The anchor is what was clicked. */
  run: (anchor?: HTMLElement) => void;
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
    rows.map(({ label, hint, icon, run, more }, index) => ({
      label: more?.label ?? label,
      ...{ hint, icon },
      separatorBefore: !index,
      children: more?.items,
      action: () => run(anchor),
    })),
  );

export const ThreadDetails = ({ sections }: { sections: ThreadDetail[][] }) => (
  <aside className="popup th-details scroll" aria-label="Thread details">
    {sections.map(
      (rows, index) =>
        rows.length > 0 && (
          <div key={index}>
            {rows.map((detail, row) => (
              <DetailRow key={row} {...detail} />
            ))}
          </div>
        ),
    )}
  </aside>
);

function DetailRow({ label, note, hint, icon, run, picks, more }: ThreadDetail) {
  const [menu, open] = useState<{ anchor: HTMLElement; keyboard: boolean }>();
  return (
    <div className="th-detail">
      <button aria-haspopup={picks ? "dialog" : undefined} onClick={(e) => run(e.currentTarget)}>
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
