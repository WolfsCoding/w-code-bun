import { lstatSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { RunAccess } from "./access";

/**
 * What "Always allow this session" covers for one request. W Code remembers the answer itself and
 * never passes a lasting one to a CLI, whose own grants reach further or last longer than the card
 * says. A request without a grant can only be approved once.
 */
export type Grant = {
  /** Completes "Always allow covers …". */
  session?: string;
  /** Equal for the requests the grant covers. A hash, as a command can hold a secret. */
  grant?: string;
};

const grant = (session: string, ...key: unknown[]): Grant => ({
  session,
  grant: new Bun.CryptoHasher("sha256").update(JSON.stringify(key)).digest("hex"),
});
/** `of` holds all that decides what happens, so another folder or option asks again. */
export const thisCommand = (of: object) => grant("this exact command", "command", sorted(of));
export const thisRequest = (...of: unknown[]) => grant("this exact request", "request", ...of);
export const everyUse = (tool: string, key: string) => grant("every use of " + tool, "tool", key);
export const everyPage = (host: string) => grant("every page on " + host, "page", host);
export const networkTo = (host: string, of: object) =>
  grant("network access to " + host, "network", sorted(of));

const sorted = (of: object) =>
  Object.entries(of)
    .filter(([, value]) => value != null)
    .sort(([a], [b]) => (a < b ? -1 : 1));

// Reject outside and linked targets before presenting an edit as a workspace-only operation.
export function inWorkspace(root: string, file: unknown) {
  if (typeof file !== "string" || !file || file.includes("\0")) return false;
  const path = relative(root, resolve(root, file));
  if (!path || isAbsolute(path)) return false;
  let current = root;
  for (const part of path.split(sep)) {
    if (part === ".." || part.toLowerCase() === ".git" || part.includes(":")) return false;
    current = join(current, part);
    if (lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) return false;
  }
  return true;
}

/**
 * In Supervised the user can let edits through as Auto-accept edits does. An edit that still asks
 * in another mode was held back for a reason, and hidden files configure agents and tools. `~1` is
 * how Windows shortens a name, which can hide the dot.
 */
export function everyEdit(access: RunAccess, root: string, files: unknown[]): Grant {
  const plain = (file: unknown) =>
    inWorkspace(root, file) &&
    !relative(root, resolve(root, String(file)))
      .split(sep)
      .some((part) => /^\.|~\d/.test(part));
  return access === "approval-required" && files.length && files.every(plain)
    ? grant("every change to files in this folder, except hidden ones", "edit")
    : {};
}
