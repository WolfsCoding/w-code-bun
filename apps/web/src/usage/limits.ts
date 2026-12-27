import { findAccount, useAccounts } from "../agents/accounts";
import { useEffect, useMemo, useState } from "react";
import type { ProviderLimits } from "@w-code/contracts";
import { call } from "../app/api";

const EVERY = 5 * 60000;

/** The limits the host last read: at the start, every few minutes in a visible window, and on `read`. */
export type LimitsState = ReturnType<typeof useLimits>;
export function useLimits() {
  const [limits, setLimits] = useState<{ list: ProviderLimits[]; now: number }>();
  const read = (fresh = false) =>
    call("usageLimits", fresh).then((list) => setLimits({ list, now: Date.now() }));
  useEffect(() => {
    const quiet = () => void read().catch(() => {});
    quiet();
    const timer = setInterval(() => document.hidden || quiet(), EVERY);
    return () => clearInterval(timer);
  }, []);
  const accounts = useAccounts();
  const visible = useMemo(
    () =>
      limits && {
        ...limits,
        list: limits.list.filter((item) => findAccount(accounts, item)?.usageAccess !== false),
      },
    [accounts, limits],
  );
  return { limits: visible, read };
}
