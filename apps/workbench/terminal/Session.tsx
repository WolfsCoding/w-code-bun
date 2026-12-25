import { useLayoutEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { commandOf } from "../../../packages/preferences/keys";
import { terminalTaken, type TerminalScreen } from "../../../packages/protocol/terminal";
import type { Look } from "../../../packages/themes";
import { call, connectTerminal } from "../app/api";
import { terminalFont } from "../settings/look";
import { usePreferences } from "../settings/context";
import { terminalTheme } from "../themes/palette";
import { SessionTools, type AddToChat } from "./SessionTools";
import type { Tab } from "./layout";
import { addLinks, type OpenFile } from "./linkProvider";
import { drawPathPrompt } from "./pathPrompt";

/** The socket broke or another page took the shell, which the host may still run. */
const mayRun = (code: number) => code === terminalTaken || code === 1006;

export function Session({
  tab,
  thread,
  look,
  windows,
  selected,
  shown,
  activate,
  open,
  addToChat,
}: {
  tab: Tab;
  thread: string;
  look: Look;
  /** Whether the host runs the shell in ConPTY. */
  windows: boolean;
  /** The tab its pane shows. It is `shown` when the panel shows that pane too. */
  selected: boolean;
  shown: boolean;
  activate: () => void;
  open: OpenFile;
  addToChat?: AddToChat;
}) {
  const { fontFamily, fontSize } = terminalFont(usePreferences());
  const view = useRef<HTMLDivElement>(null);
  const refit = useRef(() => {});
  const openFile = useRef(open);
  openFile.current = open;
  // xterm loses its scroll position when it is filled before it was ever laid out, so a shell
  // from before the reload is attached once its tab shows.
  const seen = useRef(!tab.running);
  seen.current ||= shown;
  const end = useRef<() => void>(() => void call("endTerminal", tab.id).catch(() => {}));
  const [closed, setClosed] = useState<{ text: string; running: boolean } | null>(null);
  const [start, restart] = useState({ attach: !!tab.running, again: false });
  // A page that unloads runs no cleanup, so only a tab that goes away ends its shell.
  useLayoutEffect(() => () => end.current(), []);
  useLayoutEffect(() => {
    if (!seen.current) return;
    const element = view.current!;
    const term = new Terminal({
      fontFamily,
      fontSize,
      lineHeight: 1.3,
      scrollback: 5000,
      theme: terminalTheme(look),
      minimumContrastRatio: 4.5,
      cursorBlink: true,
      cursorStyle: "underline",
      cursorInactiveStyle: "underline",
      allowProposedApi: false,
      windowsPty: windows ? { backend: "conpty" } : undefined,
    });
    tab.terminal.current = term;
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(element);
    drawPathPrompt(term);
    addLinks(term, tab.cwd, (...place) => openFile.current(...place));
    // Let the browser dispatch paste to xterm, instead of sending ^V to ConPTY.
    term.attachCustomKeyEventHandler((e) => !(windows && e.ctrlKey && commandOf(e) === "pasteTerminal"));
    const resize = () => {
      if (element.clientWidth && element.clientHeight) fit.fit();
    };
    resize();
    refit.current = resize;
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    const { id, profile, cwd } = tab;
    const run = tab.finished && tab.action?.command;
    const connection = connectTerminal(
      start.attach ? { type: "attach", id } : { type: "open", id, thread, profile, cwd, run },
      () => ({ cols: term.cols, rows: term.rows }),
    );
    let ended = false;
    if (tab.action && !run && !start.attach) connection.input(tab.action.command + "\r");
    end.current = connection.end;
    tab.clear.current = () => {
      term.clear();
      connection.clear();
    };
    const { socket } = connection;
    term.onResize(connection.resize);
    term.onData((data) => {
      if (document.activeElement === term.textarea && element.getClientRects().length)
        connection.input(data);
    });
    socket.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => {
      if (typeof data !== "string") return term.write(new Uint8Array(data));
      // The screen was drawn at this size. The shell takes this page's size after it.
      const { screen, cols, rows }: TerminalScreen = JSON.parse(data);
      term.resize(cols, rows);
      term.write(screen, resize);
    };
    socket.onclose = ({ code, reason }) => {
      term.options.disableStdin = true;
      setClosed({
        text: code === 1000 ? "Process exited with code " + reason : reason || "Terminal disconnected",
        running: mayRun(code),
      });
      ended = true;
      tab.finished?.(code === 1000 ? Number(reason) : undefined);
    };
    if (start.again) term.focus();
    return () => {
      observer.disconnect();
      socket.onmessage = socket.onclose = socket.onopen = null;
      socket.close();
      tab.terminal.current = null;
      term.dispose();
      if (!ended) tab.finished?.();
    };
  }, [tab.id, start, seen.current]);
  useLayoutEffect(() => {
    if (tab.terminal.current) tab.terminal.current.options.theme = terminalTheme(look);
  }, [look]);
  useLayoutEffect(() => {
    const term = tab.terminal.current;
    if (!term || (term.options.fontFamily === fontFamily && term.options.fontSize === fontSize)) return;
    term.options.fontFamily = fontFamily;
    term.options.fontSize = fontSize;
    refit.current();
  }, [fontFamily, fontSize]);
  return (
    <div className="term-session" hidden={!selected} onFocus={activate}>
      <SessionTools {...{ tab, thread, addToChat, shown, start }}>
        <div className="term-screen" ref={view} />
      </SessionTools>
      {closed && (
        <div role="status" className="term-exit row">
          {closed.text}
          <button
            onClick={() => {
              setClosed(null);
              restart({ attach: closed.running, again: true });
            }}
          >
            {closed.running ? "Reconnect" : "Relaunch"}
          </button>
        </div>
      )}
    </div>
  );
}
