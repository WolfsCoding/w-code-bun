import { useEffect } from "react";
import { checkAccounts, type ShownAccount } from "./accounts";
import { lastProbe, readCli, useHealthSnapshot } from "./probes";
export { readCli } from "./probes";

const FRESH = 10 * 60_000;
/** What the account's CLI last said. It is asked again after a failed turn and when it is old. */
export function useCliInfo(account: ShownAccount | undefined, failed: number | undefined) {
  const id = account?.enabled ? account.id : undefined;
  const ready = !!account?.ready;
  const snapshot = useHealthSnapshot();
  const info = id ? snapshot.get(id)?.info : undefined;
  useEffect(() => {
    if (!id) return;
    const { at = 0 } = lastProbe(id) ?? {};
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
