import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowLeft,
  Bug,
  Folder,
  GitBranch,
  GitPullRequest,
  Globe,
  Insights,
  Menu as MenuIcon,
  MessagesSquare,
  PanelLeft,
  Search,
  Settings,
  Smartphone2,
  SquareTerminal,
} from "@w-code/icons";
import type { Page, Panel } from "../app/state";
import { ProjectSwitcher } from "../threadbar/ProjectMenus";
import { shortcutText } from "../ui/shortcut";
import { ariaKey } from "@w-code/preferences/keys";
import type { ProjectActions } from "../app/workspace";
import type { Menu, NavigationTools } from "./commands";
import "./navigation.css";

function ApplicationMenu({ menus }: { menus: Menu[] }) {
  const [active, setActive] = useState<number | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  const prior = useRef<HTMLElement | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const altOnly = useRef(false);
  const selected = active === null ? undefined : menus[active];
  function open(index: number) {
    if (active === null) prior.current = document.activeElement as HTMLElement;
    setActive(index);
  }
  function dismiss(restore = false) {
    setActive(null);
    if (restore) {
      const back =
        prior.current?.isConnected &&
        prior.current !== document.body &&
        !bar.current?.contains(prior.current)
          ? prior
          : trigger;
      // The menu button and the selectors next to it take focus only once the menu is gone.
      requestAnimationFrame(() => back.current?.focus());
    }
  }
  useLayoutEffect(() => {
    if (active === null) return;
    const heading = bar.current?.querySelector<HTMLElement>('[aria-expanded="true"]');
    const popup = bar.current?.querySelector<HTMLElement>('[role="menu"]');
    if (!heading || !popup) return;
    heading.scrollIntoView({ block: "nearest", inline: "nearest" });
    popup.style.left =
      Math.max(4, Math.min(heading.getBoundingClientRect().left, innerWidth - popup.offsetWidth - 4)) +
      "px";
    popup.querySelector("button")?.focus({ preventScroll: true });
  }, [active]);
  useEffect(() => {
    function outside(e: Event) {
      if (!bar.current?.contains(e.target as Node)) dismiss();
    }
    function blur() {
      altOnly.current = false;
      dismiss();
    }
    function keys(e: KeyboardEvent) {
      altOnly.current = false;
      if (
        e.defaultPrevented ||
        e.metaKey ||
        e.ctrlKey ||
        e.shiftKey ||
        e.isComposing ||
        document.querySelector("dialog:modal,.overlay")
      )
        return;
      if (e.key === "Alt") {
        altOnly.current = true;
        return;
      }
      const shortcut = e.altKey
        ? menus.findIndex((menu) => menu.label[0].toLowerCase() === e.key.toLowerCase())
        : -1;
      if (shortcut >= 0) open(shortcut);
      else if (e.key === "F10") active === null ? open(0) : dismiss(true);
      else return;
      e.preventDefault();
      e.stopPropagation();
    }
    function release(e: KeyboardEvent) {
      if (e.key !== "Alt" || !altOnly.current) return;
      altOnly.current = false;
      if (active === null) open(0);
      else dismiss(true);
    }
    window.addEventListener("keydown", keys, true);
    window.addEventListener("keyup", release, true);
    window.addEventListener("blur", blur);
    if (active !== null) {
      window.addEventListener("pointerdown", outside, true);
      window.addEventListener("focusin", outside);
      window.addEventListener("resize", blur);
    }
    return () => {
      window.removeEventListener("keydown", keys, true);
      window.removeEventListener("keyup", release, true);
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("focusin", outside);
      window.removeEventListener("blur", blur);
      window.removeEventListener("resize", blur);
    };
  });
  return (
    <div
      ref={bar}
      className="menubar wc-menubar row"
      role="menubar"
      aria-label="Application Menu"
      onKeyDown={(e) => {
        if (active === null) return;
        const buttons = Array.from(
          e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menu"] button'),
        );
        const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
        switch (e.key) {
          case "ArrowLeft":
            open((active + menus.length - 1) % menus.length);
            break;
          case "ArrowRight":
            open((active + 1) % menus.length);
            break;
          case "ArrowUp":
            buttons[(i - 1 + buttons.length) % buttons.length]?.focus();
            break;
          case "ArrowDown":
            buttons[(i + 1) % buttons.length]?.focus();
            break;
          case "Home":
            buttons[0]?.focus();
            break;
          case "End":
            buttons.at(-1)?.focus();
            break;
          case "Escape":
            dismiss(true);
            break;
          case "Tab":
            dismiss();
            return;
          default:
            return;
        }
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {!selected ? (
        <button
          ref={trigger}
          className="wc-hamburger"
          aria-label="Application Menu"
          aria-haspopup="menu"
          data-tip="Menu"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => open(0)}
        >
          <MenuIcon />
        </button>
      ) : (
        <div className="wc-menu-open row">
          <div className="wc-headings row">
            {menus.map(({ label }, index) => (
              <button
                key={label}
                role="menuitem"
                aria-haspopup="menu"
                aria-expanded={index === active}
                onMouseDown={(e) => e.preventDefault()}
                onMouseMove={() => open(index)}
                onClick={() => open(index)}
              >
                {label}
              </button>
            ))}
          </div>
          <div role="menu" aria-label={selected.label} className="wc-menu scroll" key={selected.label}>
            {selected.groups.map((group, i) => (
              <div key={i} role="group">
                {group.map(([Glyph, name, run, hint]) => (
                  <button
                    tabIndex={-1}
                    role="menuitem"
                    key={name}
                    onMouseMove={(e) => e.currentTarget.focus({ preventScroll: true })}
                    onClick={() => {
                      dismiss();
                      run();
                    }}
                  >
                    <Glyph />
                    {name}
                    {hint && <kbd>{shortcutText(hint)}</kbd>}
                  </button>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// W Code titlebarPart.ts. Keep the data attributes consumed by the trusted WebView2 bridge.
const captions = [
  ["minimize", "Minimize", "M0 4.5H10"],
  [
    "maximize",
    "Maximize",
    "M1.5 .5H8.5Q9.5 .5 9.5 1.5V8.5Q9.5 9.5 8.5 9.5H1.5Q.5 9.5 .5 8.5V1.5Q.5 .5 1.5 .5Z",
  ],
  [
    "restore",
    "Restore",
    "M2.5 1Q3 .5 4 .5H7.5Q9.5 .5 9.5 2.5V6Q9.5 7 9 7.5 M1.5 2.5H6.5Q7.5 2.5 7.5 3.5V8.5Q7.5 9.5 6.5 9.5H1.5Q.5 9.5 .5 8.5V3.5Q.5 2.5 1.5 2.5Z",
  ],
  ["close", "Close", "M0 0L10 10M10 0L0 10"],
];
export function Titlebar({
  windows,
  sidebarOpen,
  toggleSidebar,
  menus,
  projects,
  children,
}: {
  windows: boolean;
  sidebarOpen: boolean;
  toggleSidebar: () => void;
  menus: Menu[];
  projects: ProjectActions;
  children?: ReactNode;
}) {
  return (
    <header className="wc-titlebar row">
      {windows && <span className="wc-mark" role="img" aria-label="W Code" />}
      <ApplicationMenu menus={menus} />
      <button
        className="wc-sidebar-toggle"
        aria-label="Toggle thread sidebar"
        data-tip
        aria-expanded={sidebarOpen}
        aria-controls="thread-sidebar"
        aria-keyshortcuts={ariaKey("sidebar")}
        onClick={toggleSidebar}
      >
        <PanelLeft />
      </button>
      <ProjectSwitcher projects={projects} />
      {children}
      <span className="fill" />
      {windows && (
        <div className="wc-window-controls row">
          {captions.map(([action, label, path]) => (
            <button key={action} data-window-action={action} data-tip aria-label={label}>
              <svg viewBox="0 0 10 10" aria-hidden="true">
                <path d={path} />
              </svg>
            </button>
          ))}
        </div>
      )}
    </header>
  );
}

const pages = [
  ["Pull Requests", GitPullRequest, "pullRequests"],
  ["Issues", Bug, "issues"],
] as const;
/** Below the threads: the pages that cover the workbench, or the way back from an open one. */
export function PageLinks({
  page,
  open,
  hidden,
  back,
  thread,
  usage,
}: {
  page: Page | undefined;
  open: (page: Page) => void;
  back: () => void;
  hidden: readonly string[];
  /** Without a selected thread there is no project whose page could open. */
  thread: boolean;
  usage?: () => void;
}) {
  return (
    <nav className="wc-pages row" aria-label="Pages">
      {page ? (
        <button data-tip aria-label="Back" onClick={back}>
          <ArrowLeft />
        </button>
      ) : (
        pages.map(
          ([name, Glyph, entry]) =>
            !hidden.includes(entry) && (
              <button
                key={name}
                data-tip
                aria-label={name}
                disabled={!thread}
                onClick={() => open(name)}
              >
                <Glyph />
              </button>
            ),
        )
      )}
      {!hidden.includes("usage") && (
        <button data-tip aria-label="Usage" aria-haspopup="dialog" onClick={usage}>
          <Insights />
        </button>
      )}
    </nav>
  );
}

const panels = [
  ["Threads", "Conversation", MessagesSquare],
  ["Explorer", "Thread Files", Folder],
  ["Search", "Search in Files", Search],
  ["Source Control", "Git Changes", GitBranch],
  ["Devices", "Devices", Smartphone2],
  ["Settings", "Settings", Settings],
] as const;
export function ActivityRail({
  panel,
  toggle,
  tools,
  thread,
  files,
  notice,
}: {
  panel: Panel | null;
  toggle: (name: Panel) => void;
  tools: NavigationTools;
  /** Whether a thread is open, be it one nothing was typed into. */
  thread: boolean;
  /** A new thread can browse its project before it has a message. */
  files: boolean;
  notice?: ReactNode;
}) {
  function control([name, label, Glyph]: (typeof panels)[number]) {
    return (
      <button
        key={name}
        // Threads is the name of the list on the left.
        data-tip={name === "Threads" ? label : name}
        aria-label={label}
        aria-expanded={panel === name}
        className={panel === name ? "selected" : ""}
        disabled={
          name === "Settings" ? false : name === "Threads" || name === "Devices" ? !thread : !files
        }
        onClick={() => toggle(name)}
      >
        <Glyph />
      </button>
    );
  }
  return (
    <nav className="rail wc-thread-tools" aria-label="Thread Tools">
      {panels.slice(0, -1).map(control)}
      <div className="fill" />
      {notice}
      {tools.terminal && (
        <button
          data-tip
          aria-label="Thread Terminal"
          aria-expanded={tools.terminal.active}
          onClick={tools.terminal.run}
        >
          <SquareTerminal />
        </button>
      )}
      {tools.browser && (
        <button
          data-tip="Browser"
          aria-label="Browser"
          aria-expanded={tools.browser.active}
          className={tools.browser.active ? "selected" : ""}
          onClick={tools.browser.run}
        >
          <Globe />
        </button>
      )}
      {panels.slice(-1).map(control)}
    </nav>
  );
}
