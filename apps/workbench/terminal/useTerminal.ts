import { createRef, useLayoutEffect, useRef, useState } from "react";
import type { Info, ProjectAction } from "../../../packages/protocol";
import type { Tab } from "./Session";

export type Pane = { id: string; selected: string; tabs: Tab[]; weight: number };
type Drawer = { panes: Pane[]; active: string; open: boolean; stacked: boolean };
const empty: Drawer = { panes: [], active: "", open: false, stacked: false };
export const label = (tab: Tab) =>
  tab.action?.name ?? (tab.number === 1 ? "Local" : "Local (" + tab.number + ")");

// A drawer of shells per thread. New shells start in `cwd`, the selected thread's workspace
// root. Without a selected thread there is no drawer, while other threads' shells keep running.
export function useTerminal(info: Info, confirms: boolean, thread?: string, cwd?: string) {
  const profiles = info.terminalProfiles ?? [];
  const [drawers, set] = useState(new Map<string, Drawer>());
  const drawer = (thread !== undefined && drawers.get(thread)) || empty;
  const tabs = drawer.panes.flatMap((pane) => pane.tabs);
  const current = tabs.find((tab) => tab.id === drawer.active);
  const previous = useRef<HTMLElement | null>(null);
  const [focus, requestFocus] = useState(0);
  const [closing, setClosing] = useState<Tab | null>(null);
  function confirmClose(tab: Tab) {
    if (confirms) setClosing(tab);
    else close(tab);
  }
  function cancelClose() {
    setClosing(null);
    requestFocus((n) => n + 1);
  }
  function update(patch: Partial<Drawer>) {
    if (thread === undefined) return;
    set((old) => new Map(old).set(thread, { ...(old.get(thread) ?? empty), ...patch }));
  }
  /** Ends the shells of threads that no longer exist. */
  function keep(threads: Set<string>) {
    set((old) => {
      const kept = new Map([...old].filter(([id]) => threads.has(id)));
      return kept.size === old.size ? old : kept;
    });
  }
  useLayoutEffect(() => {
    if (focus) current?.terminal.current?.focus();
  }, [focus]);
  function rememberFocus() {
    const target = document.activeElement;
    if (target instanceof HTMLElement && !target.closest(".term-panel,.overlay,.rail"))
      previous.current = target;
  }
  function select(tab: Tab, focus = true) {
    if (tab.id !== drawer.active)
      update({
        active: tab.id,
        panes: drawer.panes.map((p) => (p.tabs.includes(tab) ? { ...p, selected: tab.id } : p)),
      });
    if (focus) requestFocus((n) => n + 1);
  }
  function add(
    paneId?: string,
    profile = profiles[0],
    split?: "right" | "below",
    action?: Tab["action"],
  ) {
    if (!profile || cwd === undefined) return;
    if (!drawer.open) rememberFocus();
    let number = 1;
    while (tabs.some((t) => !t.action && t.number === number)) number++;
    const tab: Tab = { id: crypto.randomUUID(), number, profile, cwd, action, terminal: createRef() };
    const target = drawer.panes.find((p) => (paneId ? p.id === paneId : p.selected === drawer.active));
    const panes = [...drawer.panes];
    if (split || !target) {
      panes.splice(target ? panes.indexOf(target) + 1 : 0, 0, {
        id: tab.id,
        selected: tab.id,
        tabs: [tab],
        weight: 1,
      });
    } else {
      panes[panes.indexOf(target)] = { ...target, selected: tab.id, tabs: [...target.tabs, tab] };
    }
    update({ active: tab.id, panes, open: true, stacked: split ? split === "below" : drawer.stacked });
    requestFocus((n) => n + 1);
  }
  function hide() {
    update({ open: false });
    previous.current?.focus({ preventScroll: true });
  }
  function toggle() {
    if (drawer.open) return hide();
    if (!current) return add();
    rememberFocus();
    update({ open: true });
    requestFocus((n) => n + 1);
  }
  function close(tab: Tab) {
    setClosing(null);
    const owner = drawer.panes.find((p) => p.tabs.includes(tab));
    const panes = drawer.panes
      .map((p) => {
        if (!p.tabs.includes(tab)) return p;
        const rest = p.tabs.filter((t) => t !== tab);
        const next = rest[Math.min(p.tabs.indexOf(tab), rest.length - 1)];
        return { ...p, tabs: rest, selected: p.selected === tab.id ? next?.id : p.selected };
      })
      .filter((p) => p.tabs.length);
    const active =
      panes.find((p) => p.selected === drawer.active) ??
      panes.find((p) => p.id === owner?.id) ??
      panes.at(-1);
    update({ panes, active: active?.selected ?? "", open: !!active });
    if (active) requestFocus((n) => n + 1);
    else previous.current?.focus({ preventScroll: true });
  }
  function keys(e: KeyboardEvent) {
    if (!profiles.length || cwd === undefined || e.isComposing || closing || !(e.ctrlKey || e.metaKey))
      return false;
    const key = e.key.toLowerCase();
    const focused = drawer.open && current?.terminal.current?.textarea === e.target;
    const term = current?.terminal.current;
    let action: (() => void) | undefined;
    if (!e.altKey && !e.shiftKey && (key === "j" || e.code === "Backquote")) action = toggle;
    else if (!e.altKey && e.shiftKey && e.code === "Backquote") action = () => add();
    else if (focused && current && term) {
      const mac = e.metaKey;
      if ((mac ? e.shiftKey : e.altKey) && ["BracketLeft", "BracketRight"].includes(e.code))
        action = () =>
          select(
            tabs[
              (tabs.indexOf(current) + (e.code === "BracketRight" ? 1 : -1) + tabs.length) % tabs.length
            ],
          );
      else if (!e.altKey && key === "d")
        action = () => add(undefined, current.profile, e.shiftKey ? "below" : "right");
      else if (!e.altKey && key === "n") action = () => add();
      else if (!e.altKey && key === "w") action = () => confirmClose(current);
      else if (e.shiftKey && key === "home") action = () => term.scrollToTop();
      else if (e.shiftKey && key === "end") action = () => term.scrollToBottom();
      else if ((mac || e.shiftKey) && key === "a") action = () => term.selectAll();
      else if (key === "c" && (term.hasSelection() || e.shiftKey))
        action = () => {
          if (term.hasSelection())
            void navigator.clipboard.writeText(term.getSelection()).catch(() => {});
        };
    }
    if (action) {
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) action();
      return true;
    }
    return focused;
  }
  return {
    profiles,
    thread,
    drawer,
    drawers,
    current,
    update,
    keep,
    toggle,
    add,
    /** Runs a project action in a new shell of the selected thread. */
    run(action: ProjectAction) {
      // Windows PowerShell rejects `a && b`. Command Prompt cannot start in a network folder.
      const cmd = cwd?.startsWith("\\\\") ? undefined : profiles.find((p) => p === "Command Prompt");
      add(undefined, cmd, undefined, action);
    },
    hide,
    keys,
    select,
    closing,
    confirmClose,
    cancelClose,
    close,
  };
}
