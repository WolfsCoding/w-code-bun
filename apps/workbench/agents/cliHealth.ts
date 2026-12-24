import { useEffect, useSyncExternalStore } from "react";
import type { CliInfo } from "../../../packages/agents/clis";
import { call } from "../app/api";
import { checkAccounts, type ShownAccount } from "./accounts";

const FRESH = 10 * 60_000;
const read = new Map<string, { at: number; info?: CliInfo }>();
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Asks the account's CLI for its version and sign-in. No model is called. */
export async function readCli(id: string) {
  const at = Date.now();
  read.set(id, { ...read.get(id), at });
  // A host with its own agents has no CLIs to ask.
  const info = await call("cliInfo", id).catch(() => undefined);
  if (read.get(id)?.at !== at) return;
  read.set(id, { at, info });
  for (const listener of listeners) listener();
}

/** What the account's CLI last said. It is asked again after a failed turn and when it is old. */
export function useCliInfo(account: ShownAccount | undefined, failed: number | undefined) {
  const id = account?.enabled ? account.id : undefined;
  const ready = !!account?.ready;
  const info = useSyncExternalStore(subscribe, () => (id ? read.get(id)?.info : undefined));
  useEffect(() => {
    if (!id) return;
    const { at = 0 } = read.get(id) ?? {};
    if (at < Date.now() - FRESH || at < (failed ?? 0)) void readCli(id);
  }, [id, ready, failed]);
  const stuck = !!id && (!ready || info?.signedIn === false);
  useEffect(() => {
    if (!stuck) return;
    // The user comes back from a terminal the CLI was installed or signed in with.
    const again = () => {
      void readCli(id);
      if (!ready) void checkAccounts().catch(() => {});
    };
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, [id, stuck, ready]);
  return info;
}
