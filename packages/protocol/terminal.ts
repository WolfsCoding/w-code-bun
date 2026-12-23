export type TerminalProfile = "PowerShell" | "Command Prompt" | "Shell";
export type TerminalSize = { cols: number; rows: number };
/**
 * The first frame signs in and names a terminal. `open` starts its shell, also in place of one
 * that exited. `attach` returns to the shell the host still runs.
 */
export type TerminalRequest =
  | ({
      type: "open";
      token: string;
      id: string;
      thread: string;
      profile: TerminalProfile;
      cwd: string;
    } & TerminalSize)
  | { type: "attach"; token: string; id: string }
  | { type: "input"; data: string }
  | ({ type: "resize" } & TerminalSize)
  /** Drops the scrollback the host keeps. */
  | { type: "clear" }
  /** Ends the shell. A socket that only closes leaves it running. */
  | { type: "end" };
/** Sent as text to a page that attaches. Everything the shell prints after it is binary. */
export type TerminalScreen = { screen: string } & TerminalSize;
/** Close codes. A shell that exited closes with 1000 and its exit code as the reason. */
export const terminalTaken = 4000;

export type TerminalTab = {
  id: string;
  number: number;
  profile: TerminalProfile;
  /** The workspace root of the thread that opened the shell. */
  cwd: string;
  /** The project action the shell runs when it starts, which also names the tab. */
  action?: { name: string; command: string };
};
/** The terminal panel of one thread, as a page left it. */
export type TerminalLayout = {
  panes: { id: string; selected: string; tabs: TerminalTab[]; weight: number }[];
  active: string;
  open: boolean;
  stacked: boolean;
};
/** What a page needs to show the shells that already run. */
export type TerminalState = {
  sessions: (Pick<TerminalTab, "id" | "profile" | "cwd"> & { thread: string })[];
  layouts: Record<string, TerminalLayout>;
};
