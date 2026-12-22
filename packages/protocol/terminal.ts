export type TerminalProfile = "PowerShell" | "Command Prompt" | "Shell";
export type TerminalRequest =
  | { type: "open"; token: string; profile: TerminalProfile; cwd: string; cols: number; rows: number }
  | { type: "input"; data: string }
  | { type: "resize"; cols: number; rows: number };
