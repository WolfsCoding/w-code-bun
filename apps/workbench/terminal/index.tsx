import { useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent } from "react";
import { ChevronDown, EllipsisVertical, Minus, Plus, SquareTerminal, X } from "lucide-react";
import { ariaKey, shownKey } from "../../../packages/preferences/keys";
import type { Look } from "../../../packages/themes";
import { shortcutText } from "../ui/shortcut";
import type { Pane, Tab } from "./layout";
import type { OpenFile } from "./linkProvider";
import { Session } from "./Session";
import { label, useTerminal } from "./useTerminal";
import "./terminal.css";
export { useTerminal };

type Controller = ReturnType<typeof useTerminal>;

export function TerminalButton({ terminal }: { terminal: Controller }) {
  if (!terminal.profiles.length) return null;
  return (
    <button
      className="term-toggle"
      data-tip="Terminal"
      aria-label="Thread Terminal"
      aria-expanded={terminal.drawer.open}
      aria-keyshortcuts={ariaKey("terminal")}
      onMouseDown={(e) => e.preventDefault()}
      onClick={terminal.toggle}
    >
      <SquareTerminal />
    </button>
  );
}

function CloseDialog({ tab, terminal }: { tab: Tab; terminal: Controller }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    dialog.current!.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="wc-modal wc-confirm"
      aria-labelledby="term-close"
      onCancel={terminal.cancelClose}
    >
      <div className="wc-confirm-copy">
        <h2 id="term-close">Close terminal &ldquo;{label(tab)}&rdquo;?</h2>
        <p>Closing this terminal stops its shell and running commands.</p>
      </div>
      <div className="wc-confirm-actions">
        <button onClick={terminal.cancelClose}>Cancel</button>
        <button className="wc-primary" onClick={() => terminal.close(tab)}>
          Close Terminal
        </button>
      </div>
    </dialog>
  );
}

type Menu = { x: number; y: number; items: [string, () => void, string?][] };
function Popup({ menu, dismiss }: { menu: Menu; dismiss: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = ref.current!;
    node.style.left = Math.max(4, Math.min(menu.x, innerWidth - node.offsetWidth - 8)) + "px";
    node.style.top = Math.max(4, Math.min(menu.y, innerHeight - node.offsetHeight - 8)) + "px";
    node.querySelector("button")?.focus({ preventScroll: true });
    function outside(e: globalThis.PointerEvent) {
      if (!node.contains(e.target as Node)) dismiss();
    }
    window.addEventListener("pointerdown", outside, true);
    return () => window.removeEventListener("pointerdown", outside, true);
  }, [menu]);
  return (
    <div
      ref={ref}
      className="term-popup"
      role="menu"
      onKeyDown={(e) => {
        if (e.key === "Escape") dismiss();
        const buttons = Array.from(ref.current!.querySelectorAll("button"));
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          buttons[
            (buttons.indexOf(e.target as HTMLButtonElement) +
              (e.key === "ArrowDown" ? 1 : -1) +
              buttons.length) %
              buttons.length
          ].focus();
        }
      }}
    >
      {menu.items.map(([name, run, key]) => (
        <button
          key={name}
          role="menuitem"
          onClick={() => {
            dismiss();
            run();
          }}
        >
          {name}
          <kbd>{key && shortcutText(key)}</kbd>
        </button>
      ))}
    </div>
  );
}

function Header({
  terminal,
  pane,
  first,
  last,
}: {
  terminal: Controller;
  pane: Pane;
  first: boolean;
  last: boolean;
}) {
  const [menu, show] = useState<Menu | null>(null);
  const selected = pane.tabs.find((t) => t.id === pane.selected)!;
  const strip = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    strip.current
      ?.querySelector("[aria-pressed=true]")
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selected.id, terminal.thread, terminal.drawer.open]);
  function open(e: MouseEvent, tab: Tab, profiles = false) {
    e.preventDefault();
    e.stopPropagation();
    terminal.select(tab, false);
    const target = terminal.drawer.panes.find((p) => p.tabs.includes(tab))!;
    const box = e.currentTarget.getBoundingClientRect();
    const context = e.type === "contextmenu";
    show({
      x: context ? e.clientX : box.left,
      y: context ? e.clientY : box.bottom + 3,
      items: profiles
        ? terminal.profiles.map((profile) => [profile, () => terminal.add(target.id, profile)])
        : [
            ["New Terminal", () => terminal.add(target.id), shownKey("newTerminal")],
            [
              "Split Right",
              () => terminal.add(target.id, tab.profile, "right"),
              shownKey("splitTerminalRight"),
            ],
            [
              "Split Down",
              () => terminal.add(target.id, tab.profile, "below"),
              shownKey("splitTerminalDown"),
            ],
            ["Find", () => tab.find.current(), shownKey("findTerminal")],
            ["Clear Terminal", () => tab.clear.current()],
            ["Select All", () => tab.terminal.current?.selectAll(), shownKey("selectAllTerminal")],
            ["Close Terminal", () => terminal.confirmClose(tab), shownKey("closeTerminal")],
          ],
    });
  }
  return (
    <div className="term-header" onContextMenu={(e) => open(e, selected)}>
      {first && <strong>Terminal</strong>}
      <div
        className="term-tabs"
        ref={strip}
        onWheel={(e) => {
          if (!e.deltaX) e.currentTarget.scrollLeft += e.deltaY;
        }}
      >
        {pane.tabs.map((tab) => (
          <div
            key={tab.id}
            className="term-tab"
            data-active={terminal.drawer.active === tab.id}
            data-selected={tab === selected}
            onContextMenu={(e) => open(e, tab)}
            onAuxClick={(e) => {
              if (e.button === 1) terminal.confirmClose(tab);
            }}
          >
            <button
              data-tip={tab.profile}
              className="clip"
              aria-pressed={tab === selected}
              onClick={() => terminal.select(tab)}
            >
              {label(tab)}
            </button>
            <button
              data-tip
              aria-label={"Close " + label(tab)}
              onClick={() => terminal.confirmClose(tab)}
            >
              <X />
            </button>
          </div>
        ))}
      </div>
      <button data-tip aria-label="New Terminal" onClick={() => terminal.add(pane.id)}>
        <Plus />
      </button>
      <button data-tip aria-label="Terminal Profiles" onClick={(e) => open(e, selected, true)}>
        <ChevronDown />
      </button>
      {last && (
        <div className="term-actions row">
          <button data-tip aria-label="More Actions" onClick={(e) => open(e, terminal.current!)}>
            <EllipsisVertical />
          </button>
          <button data-tip aria-label="Hide Terminal" onClick={terminal.hide}>
            <Minus />
          </button>
        </div>
      )}
      {menu && (
        <Popup
          menu={menu}
          dismiss={() => {
            show(null);
            terminal.current?.terminal.current?.focus();
          }}
        />
      )}
    </div>
  );
}

export function TerminalPanel({
  terminal,
  look,
  open,
}: {
  terminal: Controller;
  look: Look;
  /** Opens a file of the selected thread's workspace. */
  open: OpenFile;
}) {
  const [height, setHeight] = useState(Math.round(innerHeight / 3));
  const { drawer, thread } = terminal;
  const resize = (delta: number) =>
    setHeight(Math.max(100, Math.min(height + delta, innerHeight - 172)));
  const drag = useRef<{ start: number; sizes: number[] } | null>(null);
  function split(e: PointerEvent<HTMLDivElement>, index: number) {
    if (!drag.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const { sizes, start } = drag.current;
    const change = (drawer.stacked ? e.clientY : e.clientX) - start;
    const next = [...sizes];
    const delta = Math.min(sizes[index + 1] - 80, Math.max(80 - sizes[index], change));
    next[index] += delta;
    next[index + 1] -= delta;
    const average = sizes.reduce((a, b) => a + b) / sizes.length;
    terminal.update({ panes: drawer.panes.map((p, i) => ({ ...p, weight: next[i] / average })) });
  }
  if (!terminal.drawers.size) return null;
  return (
    <div className="term-panel" hidden={!drawer.open} style={{ height }}>
      <div
        className="term-resize"
        role="separator"
        aria-label="Resize Terminal"
        aria-orientation="horizontal"
        tabIndex={0}
        aria-valuenow={height}
        onKeyDown={(e) => {
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            resize(e.key === "ArrowUp" ? 16 : -16);
          }
        }}
        onDoubleClick={() => setHeight(Math.round(innerHeight / 3))}
        onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId))
            resize(e.currentTarget.getBoundingClientRect().top + 2 - e.clientY);
        }}
      />
      {Array.from(terminal.drawers, ([id, state]) => (
        <div className="term-splits" key={id} data-stacked={state.stacked} hidden={thread !== id}>
          {state.panes.map((pane, i) => (
            <div className="term-cell" key={pane.id} style={{ flex: pane.weight + " 1 0" }}>
              <section className="term-pane" aria-label="Terminal">
                {thread === id && drawer.open && (
                  <Header
                    terminal={terminal}
                    pane={pane}
                    first={!i}
                    last={i === state.panes.length - 1}
                  />
                )}
                {pane.tabs.map((tab) => (
                  <Session
                    key={tab.id}
                    tab={tab}
                    thread={id}
                    look={look}
                    windows={terminal.windows}
                    selected={pane.selected === tab.id}
                    shown={thread === id && drawer.open && pane.selected === tab.id}
                    activate={() => terminal.select(tab, false)}
                    open={open}
                  />
                ))}
              </section>
              {i < state.panes.length - 1 && (
                <div
                  className="term-sash"
                  onPointerDown={(e) => {
                    e.currentTarget.setPointerCapture(e.pointerId);
                    const cells = e.currentTarget.parentElement!.parentElement!.children;
                    drag.current = {
                      start: drawer.stacked ? e.clientY : e.clientX,
                      sizes: Array.from(cells, (c) => (drawer.stacked ? c.clientHeight : c.clientWidth)),
                    };
                  }}
                  onPointerMove={(e) => split(e, i)}
                />
              )}
            </div>
          ))}
        </div>
      ))}
      {terminal.closing && <CloseDialog tab={terminal.closing} terminal={terminal} />}
    </div>
  );
}
