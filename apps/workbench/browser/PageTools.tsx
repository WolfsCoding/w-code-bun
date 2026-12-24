import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  EllipsisVertical,
  MonitorSmartphone,
  Percent,
  RefreshCw,
  RotateCw,
  ScrollText,
  Search,
  SunMoon,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { shownKey } from "../../../packages/preferences/keys";
import {
  presets,
  validSize,
  type BrowserTab,
  type LogEntry,
  type Scheme,
  type Size,
} from "../../../packages/browser/types";
import { ActionMenu, type MenuItem } from "../ui/popover";
import { shortcutText } from "../ui/shortcut";
import { browser } from "./client";

const schemes: Record<Scheme, string> = { system: "System", light: "Light", dark: "Dark" };
const same = (a: Size, b?: Size) => a.width === b?.width && a.height === b?.height;
const setSize = (tab: BrowserTab, size: Size | null) =>
  browser.send({ type: "viewport", tab: tab.id, size });

/**
 * Page size, colors and console of a tab, and a menu with the rest. In a narrow panel the menu
 * holds everything, after `hidden`, which are the buttons the panel had no room for.
 */
export function PageTools({
  tab,
  console: shown,
  toggleConsole,
  find,
  narrow,
  hidden,
}: {
  tab?: BrowserTab;
  console: boolean;
  toggleConsole: () => void;
  find: () => void;
  narrow: boolean;
  hidden: MenuItem[];
}) {
  const [menu, open] = useState<{ anchor: HTMLElement; label: string; items: MenuItem[] }>();
  const disabled = !tab?.url;
  const zoom = (step: -1 | 0 | 1) => () => browser.send({ type: "zoom", tab: tab!.id, step });
  const more = (): MenuItem[] => [
    ...hidden,
    ...(narrow
      ? [
          { label: "Page size", icon: <MonitorSmartphone />, children: sizes() },
          { label: "Page appearance", icon: <SunMoon />, children: looks() },
          {
            label: shown ? "Hide console" : "Console",
            icon: <ScrollText />,
            action: toggleConsole,
          },
        ]
      : []),
    {
      label: "Find on page",
      icon: <Search />,
      hint: shortcutText(shownKey("find")),
      action: find,
      separatorBefore: true,
    },
    { label: "Zoom in", icon: <ZoomIn />, hint: shortcutText("Ctrl++"), action: zoom(1) },
    { label: "Zoom out", icon: <ZoomOut />, hint: shortcutText("Ctrl+-"), action: zoom(-1) },
    {
      label: "Actual size",
      icon: <Percent />,
      hint: shortcutText("Ctrl+0"),
      disabled: tab!.zoom === 1,
      action: zoom(0),
    },
    {
      label: "Hard reload",
      icon: <RefreshCw />,
      hint: shortcutText("Ctrl+Shift+R"),
      separatorBefore: true,
      action: () => browser.send({ type: "reload", tab: tab!.id, hard: true }),
    },
  ];
  const sizes = (): MenuItem[] => [
    { label: "Fit the panel", checked: !tab!.viewport, action: () => setSize(tab!, null) },
    ...Object.entries(presets).map(([label, size], index) => ({
      label,
      checked: same(size, tab!.viewport),
      separatorBefore: index === 0,
      action: () => setSize(tab!, size),
    })),
  ];
  const looks = (): MenuItem[] =>
    (Object.keys(schemes) as Scheme[]).map((scheme) => ({
      label: schemes[scheme],
      checked: tab!.scheme === scheme,
      action: () => browser.send({ type: "scheme", tab: tab!.id, scheme }),
    }));
  return (
    <>
      {!narrow && (
        <>
          <button
            data-tip
            aria-label="Page size"
            aria-haspopup="menu"
            className={tab?.viewport ? "selected" : ""}
            disabled={disabled}
            onClick={(e) => open({ anchor: e.currentTarget, label: "Page size", items: sizes() })}
          >
            <MonitorSmartphone />
          </button>
          <button
            data-tip
            aria-label="Page appearance"
            aria-haspopup="menu"
            className={tab && tab.scheme !== "system" ? "selected" : ""}
            disabled={disabled}
            onClick={(e) => open({ anchor: e.currentTarget, label: "Page appearance", items: looks() })}
          >
            <SunMoon />
          </button>
          <button
            data-tip={
              tab?.errors
                ? `Console · ${tab.errors} ${tab.errors === 1 ? "error" : "errors"}`
                : "Console"
            }
            aria-label="Console"
            aria-pressed={shown}
            className={shown ? "selected" : ""}
            disabled={disabled}
            onClick={toggleConsole}
          >
            <ScrollText />
            {!!tab?.errors && <span className="wb-errors">{tab.errors > 99 ? "99+" : tab.errors}</span>}
          </button>
        </>
      )}
      <button
        data-tip
        aria-label="More"
        aria-haspopup="menu"
        disabled={disabled}
        onClick={(e) => open({ anchor: e.currentTarget, label: "More", items: more() })}
      >
        <EllipsisVertical />
      </button>
      {menu && <ActionMenu {...menu} align="end" onClose={() => open(undefined)} />}
    </>
  );
}

export function SizeBar({ tab, size }: { tab: BrowserTab; size: Size }) {
  const [typed, type] = useState<{ width: string; height: string }>();
  const shown = typed ?? { width: String(size.width), height: String(size.height) };
  const next = { width: Number(shown.width), height: Number(shown.height) };
  function apply() {
    type(undefined);
    if (validSize(next) && !same(next, size)) setSize(tab, next);
  }
  const field = (name: "width" | "height") => (
    <input
      aria-label={name === "width" ? "Page width" : "Page height"}
      inputMode="numeric"
      value={shown[name]}
      onChange={(e) => type({ ...shown, [name]: e.target.value.replace(/\D/g, "").slice(0, 4) })}
      onBlur={apply}
      onKeyDown={(e) => e.key === "Enter" && apply()}
    />
  );
  return (
    <div className="wb-bar wb-size">
      {field("width")} × {field("height")}
      <button
        data-tip
        aria-label="Rotate"
        onClick={() => setSize(tab, { width: size.height, height: size.width })}
      >
        <RotateCw />
      </button>
      <button onClick={() => setSize(tab, null)}>Fit the panel</button>
    </div>
  );
}

export function ConsoleDrawer({ tab, close }: { tab: string; close: () => void }) {
  const [entries, log] = useState<LogEntry[]>([]);
  const list = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useEffect(() => {
    const stop = browser.listen((event) => {
      if (event.type !== "console" || event.tab !== tab) return;
      log((old) => (event.reset ? event.entries : [...old, ...event.entries].slice(-200)));
    });
    browser.send({ type: "console", tab });
    return () => {
      stop();
      browser.send({ type: "console", tab: null });
    };
  }, [tab]);
  useLayoutEffect(() => {
    if (follow.current) list.current!.scrollTop = list.current!.scrollHeight;
  }, [entries]);
  return (
    <section className="wb-console" aria-label="Console">
      <div className="wb-bar">
        <span className="fill">Console</span>
        <button
          data-tip
          aria-label="Clear console"
          onClick={() => browser.send({ type: "clearConsole", tab })}
        >
          <Trash2 />
        </button>
        <button data-tip aria-label="Close console" onClick={close}>
          <X />
        </button>
      </div>
      <div
        className="wb-log"
        ref={list}
        role="log"
        tabIndex={0}
        onScroll={({ currentTarget: { scrollHeight, scrollTop, clientHeight } }) => {
          follow.current = scrollHeight - scrollTop - clientHeight < 20;
        }}
      >
        {entries.length ? (
          entries.map(({ level, text, source, time }, index) => (
            <p key={time + "-" + index} data-level={level}>
              <span>{text}</span>
              {source && <small>{source.replace(/^https?:\/\/[^/]+/, "") || source}</small>}
            </p>
          ))
        ) : (
          <p>Nothing logged yet.</p>
        )}
      </div>
    </section>
  );
}
