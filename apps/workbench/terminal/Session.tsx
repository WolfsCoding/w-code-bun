import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { commandOf } from "../../../packages/preferences/keys";
import type { ProjectAction } from "../../../packages/protocol";
import type { TerminalProfile } from "../../../packages/protocol/terminal";
import type { Look } from "../../../packages/themes";
import { connectTerminal } from "../api";
import { terminalFont } from "../settings/look";
import { usePreferences } from "../settings/context";
import { terminalTheme } from "../themes/palette";

export type Tab = {
  id: string;
  number: number;
  profile: TerminalProfile;
  /** The workspace root of the thread that opened the shell. */
  cwd: string;
  /** The project action the shell runs when it starts, which also names the tab. */
  action?: Pick<ProjectAction, "id" | "name" | "command">;
  /**
   * Present when the action started by itself. The terminal then ends with the command, and
   * this gets its exit code each time, or nothing when it was cut off.
   */
  finished?: (code?: number) => void;
  terminal: RefObject<Terminal | null>;
};

export function Session({
  tab,
  look,
  selected,
  activate,
}: {
  tab: Tab;
  look: Look;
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
      theme: terminalTheme(look),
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
      (e) => !(tab.profile !== "Shell" && e.ctrlKey && commandOf(e) === "pasteTerminal"),
    );
    const resize = () => {
      if (element.clientWidth && element.clientHeight) fit.fit();
    };
    resize();
    refit.current = resize;
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    const connection = connectTerminal(
      tab.profile,
      tab.cwd,
      () => ({ cols: term.cols, rows: term.rows }),
      tab.finished && tab.action?.command,
    );
    let ended = false;
    if (tab.action && !tab.finished) connection.input(tab.action.command + "\r");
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
      ended = true;
      tab.finished?.(event.code === 1000 ? Number(event.reason) : undefined);
    };
    if (generation) term.focus();
    return () => {
      observer.disconnect();
      socket.onmessage = socket.onclose = socket.onopen = null;
      socket.close();
      tab.terminal.current = null;
      term.dispose();
      if (!ended) tab.finished?.();
    };
  }, [tab.id, generation]);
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
