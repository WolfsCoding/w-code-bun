export type TerminalProfile = "PowerShell" | "Command Prompt" | "Shell";
export type TerminalRequest =
  | {
      type: "open";
      token: string;
      profile: TerminalProfile;
      cwd: string;
      cols: number;
      rows: number;
      /** One command to run instead of an interactive shell. The terminal ends with its exit code. */
      run?: string;
    }
  | { type: "input"; data: string }
  | { type: "resize"; cols: number; rows: number };
