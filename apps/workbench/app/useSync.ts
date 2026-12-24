import { useEffect, useRef } from "react";
import type { SyncChanges } from "../../../packages/protocol/sync";
import { call, listen } from "./api";

/** Hands `apply` what other windows and devices changed on this host. */
export function useSync(apply: (changes: SyncChanges) => void) {
  const latest = useRef(apply);
  latest.current = apply;
  useEffect(() => {
    let live = true;
    let asking = false;
    let again = false;
    async function ask() {
      if (asking) {
        again = true;
        return;
      }
      asking = true;
      do {
        again = false;
        const changes = await call("sync").catch(() => undefined);
        if (live && changes) latest.current(changes);
      } while (live && again);
      asking = false;
    }
    const stop = listen(() => void ask());
    return () => {
      live = false;
      stop();
    };
  }, []);
}
