// Browser-safe: the workbench imports this file directly.
export const accessModes = ["approval-required", "auto-accept-edits", "auto", "full-access"] as const;
/** A thread's permission mode. The names are T3 Code's runtime modes. */
export type Access = (typeof accessModes)[number];
/** What one turn runs with. The workbench asks for no read-only turn. A custom frontend can. */
export type RunAccess = Access | "read-only";

export function isAccess(value: unknown): value is Access {
  return accessModes.includes(value as Access);
}
export function isRunAccess(value: unknown): value is RunAccess {
  return value === "read-only" || isAccess(value);
}

/**
 * Threads saved before permission modes held "read-only" or "workspace-write". Each maps to
 * the mode that grants no more: Claude asked before every edit, and Codex ran in the workspace
 * sandbox that Auto-accept edits still uses.
 */
export function savedAccess(value: unknown, provider: "codex" | "claude"): Access {
  if (isAccess(value)) return value;
  return value === "workspace-write" && provider === "codex" ? "auto-accept-edits" : "approval-required";
}
