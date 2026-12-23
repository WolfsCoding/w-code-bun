import { createRef, useLayoutEffect, useRef, useState } from "react";
import type { Command } from "../../../packages/preferences/keymap";
import { commandOf } from "../../../packages/preferences/keys";
import type { Info, ProjectAction } from "../../../packages/protocol";
import type { Tab } from "./Session";

const isPasteKey = (e: KeyboardEvent) =>
  (e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "v";

export type Pane = { id: string; selected: string; tabs: Tab[]; weight: number };
type Drawer = { panes: Pane[]; active: string; open: boolean; stacked: boolean };
const empty: Drawer = { panes: [], active: "", open: false, stacked: false };
export const label = (tab: Tab) =>
  tab.action?.name ?? (tab.number === 1 ? "Local" : "Local (" + tab.number + ")");

/** `drawer` without the tabs `gone` picks. Its active pane stays active while it has a tab left. */
function without(drawer: Drawer, gone: (tab: Tab) => boolean): Drawer {
  const owner = drawer.panes.find((p) => p.selected === drawer.active);
  const panes = drawer.panes
    .map((p) => {
      const rest = p.tabs.filter((tab) => !gone(tab));
      if (rest.some((tab) => tab.id === p.selected)) return { ...p, tabs: rest };
      const index = p.tabs.findIndex((tab) => tab.id === p.selected);
      return { ...p, tabs: rest, selected: rest[Math.min(index, rest.length - 1)]?.id };
    })
    .filter((p) => p.tabs.length);
  const active = panes.find((p) => p.id === owner?.id) ?? panes.at(-1);
  return { ...drawer, panes, active: active?.selected ?? "", open: drawer.open && !!active };
}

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
    const next = without(drawer, (item) => item === tab);
    update(next);
    if (next.open) requestFocus((n) => n + 1);
    else previous.current?.focus({ preventScroll: true });
  }
  // Windows PowerShell rejects `a && b`. Command Prompt cannot start in a network folder.
  const actionProfile = (folder?: string) =>
    (!folder?.startsWith("\\\\") && profiles.find((p) => p === "Command Prompt")) || profiles[0];
  /** Runs an action by itself for any thread, in a tab that ends with the command. */
  function start(id: string, folder: string, action: ProjectAction, finished: Tab["finished"]) {
    const profile = actionProfile(folder);
    if (!profile) return;
    const tab: Tab = {
      id: crypto.randomUUID(),
      number: 0,
      profile,
      cwd: folder,
      action,
      finished,
      terminal: createRef(),
    };
    set((old) => {
      const { panes, active, ...rest } = old.get(id) ?? empty;
      const target = panes.find((p) => p.selected === active);
      const next = target
        ? panes.map((p) => (p === target ? { ...p, selected: tab.id, tabs: [...p.tabs, tab] } : p))
        : [...panes, { id: tab.id, selected: tab.id, tabs: [tab], weight: 1 }];
      return new Map(old).set(id, { ...rest, panes: next, active: tab.id, open: true });
    });
    return tab;
  }
  /** Closes the tabs of any thread that `gone` picks, without asking. */
  function end(id: string, gone: (tab: Tab) => boolean) {
    set((old) => {
      const drawer = old.get(id);
      return drawer?.panes.some((p) => p.tabs.some(gone))
        ? new Map(old).set(id, without(drawer, gone))
        : old;
    });
  }
  function keys(e: KeyboardEvent) {
    if (!profiles.length || cwd === undefined || closing) return false;
    const command = commandOf(e);
    if (!command) return false;
    const actions: Partial<Record<Command, () => void>> = { terminal: toggle, newTerminal: () => add() };
    const term = current?.terminal.current;
    if (drawer.open && current && term) {
      const step = (by: number) => () =>
        select(tabs[(tabs.indexOf(current) + by + tabs.length) % tabs.length]);
      Object.assign(actions, {
        nextTerminal: step(1),
        previousTerminal: step(-1),
        splitTerminalRight: () => add(undefined, current.profile, "right"),
        splitTerminalDown: () => add(undefined, current.profile, "below"),
        closeTerminal: () => confirmClose(current),
        scrollTerminalTop: () => term.scrollToTop(),
        scrollTerminalBottom: () => term.scrollToBottom(),
        selectAllTerminal: () => term.selectAll(),
        copyTerminal: () => {
          if (term.hasSelection())
            void navigator.clipboard.writeText(term.getSelection()).catch(() => {});
        },
        // The browser pastes by itself, with files and line endings, under its own shortcut.
        ...(!isPasteKey(e) && {
          pasteTerminal: () =>
            void navigator.clipboard
              .readText()
              .then((text) => term.paste(text))
              .catch(() => {}),
        }),
      } satisfies typeof actions);
    }
    const action = actions[command];
    if (!action) return false;
    e.preventDefault();
    e.stopPropagation();
    if (!e.repeat) action();
    return true;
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
    run: (action: ProjectAction) => add(undefined, actionProfile(cwd), undefined, action),
    start,
    end,
    hide,
    keys,
    select,
    closing,
    confirmClose,
    cancelClose,
    close,
  };
}
