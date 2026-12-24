import { createRef, type RefObject } from "react";
import type { Terminal } from "@xterm/xterm";
import type { TerminalLayout, TerminalState, TerminalTab } from "../../../packages/protocol/terminal";

export type Tab = TerminalTab & {
  /** The host ran this shell before the page loaded, so the tab attaches to it. */
  running?: true;
  /**
   * Present when the action started by itself. The terminal then ends with the command, and
   * this gets its exit code each time, or nothing when it was cut off.
   */
  finished?: (code?: number) => void;
  terminal: RefObject<Terminal | null>;
  /** Empties the scrollback here and on the host. */
  clear: RefObject<() => void>;
  /** Opens the find bar. */
  find: RefObject<() => void>;
};
export function viewOf(tab: TerminalTab): Tab {
  return {
    ...tab,
    terminal: createRef(),
    clear: { current: () => {} },
    find: { current: () => {} },
  };
}
export type Pane = { id: string; selected: string; tabs: Tab[]; weight: number };
export type Drawer = { panes: Pane[]; active: string; open: boolean; stacked: boolean };
export const empty: Drawer = { panes: [], active: "", open: false, stacked: false };

/** What the host keeps of a drawer. */
export function layoutOf({ panes, active, open, stacked }: Drawer): TerminalLayout {
  return {
    panes: panes.map((pane) => ({
      ...pane,
      tabs: pane.tabs.map(({ id, number, profile, cwd, action }) => ({
        id,
        number,
        profile,
        cwd,
        action,
      })),
    })),
    active,
    open,
    stacked,
  };
}

/** The lowest number no tab named after its place has. */
export function freeNumber(tabs: Pick<TerminalTab, "action" | "number">[]) {
  let number = 1;
  while (tabs.some((tab) => !tab.action && tab.number === number)) number++;
  return number;
}

/**
 * The drawers of a page that loads again. A tab returns when the host still has its shell. A
 * shell whose tab was not saved in time gets a new one, so none runs unseen.
 */
export function restoreDrawers({ sessions, layouts }: TerminalState, threads: Set<string>) {
  const drawers = new Map<string, Drawer>();
  const left = new Map(sessions.map((session) => [session.id, session]));
  const revive = (tab: TerminalTab): Tab => ({ ...viewOf(tab), running: true });
  for (const [thread, layout] of Object.entries(layouts)) {
    if (!threads.has(thread)) continue;
    try {
      const taken = new Set<string>();
      const take = ({ id }: TerminalTab) => left.has(id) && !taken.has(id) && !!taken.add(id);
      const panes = layout.panes.flatMap((pane) => {
        const tabs = pane.tabs.filter(take).map(revive);
        if (!tabs.length) return [];
        const selected = tabs.find((tab) => tab.id === pane.selected) ?? tabs.at(-1)!;
        return [{ id: pane.id, weight: pane.weight, tabs, selected: selected.id }];
      });
      if (!panes.length) continue;
      const active = panes.find((pane) => pane.selected === layout.active) ?? panes.at(-1)!;
      drawers.set(thread, {
        panes,
        active: active.selected,
        open: layout.open,
        stacked: layout.stacked,
      });
      for (const id of taken) left.delete(id);
    } catch {
      // Another frontend of this host wrote it. Its shells get new tabs below.
    }
  }
  for (const { id, thread, profile, cwd } of left.values()) {
    if (!threads.has(thread)) continue;
    const drawer = drawers.get(thread) ?? { ...empty, open: true };
    const number = freeNumber(drawer.panes.flatMap((pane) => pane.tabs));
    const tab = revive({ id, number, profile, cwd });
    const [first, ...rest] = drawer.panes;
    drawers.set(thread, {
      ...drawer,
      panes: first
        ? [{ ...first, tabs: [...first.tabs, tab] }, ...rest]
        : [{ id, selected: id, tabs: [tab], weight: 1 }],
      active: drawer.active || id,
    });
  }
  return drawers;
}
