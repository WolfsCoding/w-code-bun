import type { Preferences } from "../../../packages/preferences";

type Shells = Pick<Preferences, "terminalShell" | "terminalShells">;

/** The shells a new terminal can start. Without one the host found, it has no terminals. */
export const shellNames = (found: string[], { terminalShells }: Shells) =>
  found.length ? [...new Set([...found, ...terminalShells.map((shell) => shell.name)])] : [];

export function defaultShell(found: string[], prefs: Shells) {
  const names = shellNames(found, prefs);
  return names.includes(prefs.terminalShell) ? prefs.terminalShell : names[0];
}

/**
 * Windows PowerShell rejects the `a && b` of project actions. Command Prompt cannot start in a
 * network folder.
 */
export const actionShell = (found: string[], cwd = "") =>
  cwd.startsWith("\\\\") || !found.includes("Command Prompt") ? found[0] : "Command Prompt";
