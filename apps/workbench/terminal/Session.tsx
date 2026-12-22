import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Terminal, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import type { Theme } from "../../../packages/protocol";
import type { TerminalProfile } from "../../../packages/protocol/terminal";
import { connectTerminal } from "../api";
import { terminalFont } from "../settings/look";
import { usePreferences } from "../settings/context";

export type Tab = {
  id: string;
  number: number;
  profile: TerminalProfile;
  terminal: RefObject<Terminal | null>;
};

// W Code theme-defaults/themes/wc-midnight.json
const midnight: ITheme = {
  background: "#191a1c",
  foreground: "#dfe1e5",
  cursor: "#ffffff",
  cursorAccent: "#191a1c",
  selectionBackground: "#4068a680",
  selectionInactiveBackground: "#43516b80",
  black: "#111318",
  blue: "#75aaff",
  cyan: "#66ccd7",
  green: "#69c994",
  magenta: "#c396ef",
  red: "#f47c7c",
  white: "#cbd0db",
  yellow: "#eab968",
  brightBlack: "#858c9c",
  brightBlue: "#a0c6ff",
  brightCyan: "#9ce9ef",
  brightGreen: "#99e5b5",
  brightMagenta: "#dcb8ff",
  brightRed: "#ffa3a0",
  brightWhite: "#f4f6fa",
  brightYellow: "#ffdb94",
};
const themes: Record<Theme, ITheme> = {
  midnight,
  dark: { ...midnight, background: "#121314", foreground: "#bfbfbf" },
  light: {
    background: "#ffffff",
    foreground: "#262626",
    cursor: "#262626",
    cursorAccent: "#ffffff",
    selectionBackground: "#2674b74d",
    brightWhite: "#383838",
    brightYellow: "#8a5a00",
    brightGreen: "#157743",
    brightCyan: "#006978",
  },
};

export function Session({
  tab,
  theme,
  selected,
  activate,
}: {
  tab: Tab;
  theme: Theme;
  selected: boolean;
  activate: () => void;
}) {
  const { fontFamily, fontSize } = terminalFont(usePreferences());
  const view = useRef<HTMLDivElement>(null);
  const refit = useRef(() => {});
  const [exit, setExit] = useState("");
  const [generation, restart] = useState(0);
  useLayoutEffect(() => {
    const element = view.current!;
    const term = new Terminal({
      fontFamily,
      fontSize,
      lineHeight: 1.15,
      scrollback: 5000,
      theme: themes[theme],
      cursorBlink: true,
      allowProposedApi: false,
      windowsPty: tab.profile === "Shell" ? undefined : { backend: "conpty" },
    });
    tab.terminal.current = term;
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(element);
    // Let the browser dispatch paste to xterm, instead of sending ^V to ConPTY.
    term.attachCustomKeyEventHandler(
      (e) => !(tab.profile !== "Shell" && e.ctrlKey && !e.altKey && e.key.toLowerCase() === "v"),
    );
    const resize = () => {
      if (element.clientWidth && element.clientHeight) fit.fit();
    };
    resize();
    refit.current = resize;
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    const connection = connectTerminal(tab.profile, () => ({ cols: term.cols, rows: term.rows }));
    const { socket } = connection;
    term.onResize(connection.resize);
    term.onData((data) => {
      if (document.activeElement === term.textarea && element.getClientRects().length)
        connection.input(data);
    });
    socket.onmessage = (event) => term.write(new Uint8Array(event.data));
    socket.onclose = (event) => {
      term.options.disableStdin = true;
      setExit(
        event.code === 1000
          ? "Process exited with code " + event.reason
          : event.reason || "Terminal disconnected",
      );
    };
    if (generation) term.focus();
    return () => {
      observer.disconnect();
      socket.onmessage = socket.onclose = socket.onopen = null;
      socket.close();
      tab.terminal.current = null;
      term.dispose();
    };
  }, [tab.id, generation]);
  useLayoutEffect(() => {
    if (tab.terminal.current) tab.terminal.current.options.theme = themes[theme];
  }, [theme]);
  useLayoutEffect(() => {
    const term = tab.terminal.current;
    if (!term || (term.options.fontFamily === fontFamily && term.options.fontSize === fontSize)) return;
    term.options.fontFamily = fontFamily;
    term.options.fontSize = fontSize;
    refit.current();
  }, [fontFamily, fontSize]);
  return (
    <div className="term-session" hidden={!selected} onFocus={activate}>
      <div className="term-screen" ref={view} />
      {exit && (
        <div role="status" className="term-exit row">
          {exit}
          <button
            onClick={() => {
              setExit("");
              restart((n) => n + 1);
            }}
          >
            Relaunch
          </button>
        </div>
      )}
    </div>
  );
}
