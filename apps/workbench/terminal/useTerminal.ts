import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Preferences } from "../../../packages/preferences";
import type { Command } from "../../../packages/preferences/keymap";
import { commandOf } from "../../../packages/preferences/keys";
import type { Info, ProjectAction } from "../../../packages/protocol";
import { call } from "../api";
import { empty, freeNumber, layoutOf, restoreDrawers, viewOf, type Drawer, type Tab } from "./layout";
import { actionShell, defaultShell, shellNames } from "./profiles";

const isPasteKey = (e: KeyboardEvent) =>
  (e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "v";

export const label = (tab: Tab) =>
  tab.action?.name ?? (tab.number === 1 ? "Local" : "Local (" + tab.number + ")");

// A drawer of shells per thread. New shells start in `cwd`, the selected thread's workspace
// root. Without a selected thread there is no drawer, while other threads' shells keep running.
export function useTerminal(info: Info, preferences: Preferences, thread?: string, cwd?: string) {
  const found = info.terminalProfiles ?? [];
  const profiles = shellNames(found, preferences);
  const [drawers, set] = useState(() => {
    const threads = new Set(info.state.threads.map((item) => item.id));
    return info.terminals ? restoreDrawers(info.terminals, threads) : new Map<string, Drawer>();
  });
  useEffect(() => {
    // The thread of a shell can be gone, such as one that was never saved.
    for (const { id, thread } of info.terminals?.sessions ?? [])
      if (!drawers.has(thread)) void call("endTerminal", id).catch(() => {});
  }, []);
  // The host keeps the arrangement, since a window that opens again has no storage of the last.
  const arranged = useRef(new Map<string, Drawer>());
  useEffect(() => {
    const timer = setTimeout(() => {
      const before = arranged.current;
      arranged.current = drawers;
      for (const id of new Set([...before.keys(), ...drawers.keys()])) {
        const next = drawers.get(id);
        if (next !== before.get(id))
          void call("arrangeTerminals", id, next ? layoutOf(next) : null).catch(() => {});
      }
    }, 100);
    return () => clearTimeout(timer);
  }, [drawers]);
  const drawer = (thread !== undefined && drawers.get(thread)) || empty;
  const tabs = drawer.panes.flatMap((pane) => pane.tabs);
  const current = tabs.find((tab) => tab.id === drawer.active);
  const previous = useRef<HTMLElement | null>(null);
  const [focus, requestFocus] = useState(0);
  const [closing, setClosing] = useState<Tab | null>(null);
  function confirmClose(tab: Tab) {
    if (preferences.confirmTerminalClose) setClosing(tab);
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
    profile = defaultShell(found, preferences),
    split?: "right" | "below",
    action?: Tab["action"],
  ) {
    if (!profile || cwd === undefined) return;
    if (!drawer.open) rememberFocus();
    const tab = viewOf({ id: crypto.randomUUID(), number: freeNumber(tabs), profile, cwd, action });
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
    /** Whether the host runs its shells in ConPTY. */
    windows: found.includes("Command Prompt"),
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
      add(undefined, actionShell(found, cwd), undefined, action);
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
