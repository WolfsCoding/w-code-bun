import { useEffect, useRef } from "react";
import type { Preferences } from "@w-code/preferences";
import { allowBackground, type Power } from "@w-code/preferences/background";
import { call } from "./api";

type Battery = { charging: boolean; level: number };
export function useBackgroundPolicy(prefs: Preferences) {
  const host = useRef<Power>({});
  const battery = useRef<Battery | undefined>(undefined);
  const recent = useRef(0);
  const latest = useRef(prefs);
  latest.current = prefs;
  const foreground = () =>
    !document.hidden && (document.hasFocus() || Date.now() - recent.current < 60000);
  const ready = useRef(false);
  useEffect(() => {
    let stopped = false;
    const power = navigator as Navigator & { getBattery?: () => Promise<Battery> };
    power
      .getBattery?.()
      .then((b) => {
        if (!stopped) battery.current = b;
      })
      .catch(() => {});
    let timer: ReturnType<typeof setTimeout>;
    let pending = false;
    async function poll() {
      if (pending) return;
      clearTimeout(timer);
      pending = true;
      const next = await call("hostPower").catch(() => ({}));
      pending = false;
      if (stopped) return;
      host.current = next;
      ready.current = true;
      timer = setTimeout(
        poll,
        1000 * (foreground() ? prefs.powerActiveSeconds : prefs.powerIdleSeconds),
      );
    }
    const interact = () => {
      const was = foreground();
      recent.current = Date.now();
      if (!was) void poll();
    };
    window.addEventListener("pointerdown", interact);
    window.addEventListener("keydown", interact);
    window.addEventListener("focus", poll);
    window.addEventListener("blur", poll);
    document.addEventListener("visibilitychange", poll);
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
      window.removeEventListener("pointerdown", interact);
      window.removeEventListener("keydown", interact);
      window.removeEventListener("focus", poll);
      window.removeEventListener("blur", poll);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [prefs.powerActiveSeconds, prefs.powerIdleSeconds]);
  return () => {
    const b = battery.current;
    const client = { onBattery: b && !b.charging, lowPower: b && !b.charging && b.level <= 0.2 };
    return ready.current && allowBackground(latest.current, foreground(), host.current, client);
  };
}
