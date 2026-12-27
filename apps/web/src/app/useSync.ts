import * as Effect from "effect/Effect";
import { useEffect, useRef, useState } from "react";
import type { Info } from "@w-code/contracts";
import { listen, runtime } from "./api";
import { stateWriter, type Apply } from "./persist";
import { onChanges } from "./subscriptions";

/** Hands `apply` what other windows and devices changed on this host. */
export function useSync(info: Info, apply: Apply) {
  const latest = useRef(apply);
  latest.current = apply;
  const [writer] = useState(() => stateWriter(info, (...args) => latest.current(...args)));
  const canRead = !info.remote?.scopes || info.remote.scopes.includes("threads");
  useEffect(
    () =>
      !canRead
        ? undefined
        : runtime.runCallback(
            onChanges(listen, writer.refresh.pipe(Effect.catch((error) => Effect.logWarning(error)))),
          ),
    [writer, canRead],
  );
  return writer;
}
