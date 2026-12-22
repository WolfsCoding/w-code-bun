import { useSyncExternalStore } from "react";
import type { Provider } from "../../../packages/protocol";
import { call } from "../api";
import type { Live } from "./models";

let live: Live = {};
const asked = new Set<Provider>();
const listeners = new Set<() => void>();

/** Asks a provider's CLI for its models once. The host keeps the answer. */
export function loadModels(provider: Provider) {
  if (asked.has(provider)) return;
  asked.add(provider);
  call("models", provider).then(
    (models) => {
      if (!models.length) return;
      live = { ...live, [provider]: models };
      for (const notify of listeners) notify();
    },
    () => asked.delete(provider),
  );
}

export const liveModels = () => live;

export function useLiveModels() {
  return useSyncExternalStore((notify) => {
    listeners.add(notify);
    return () => listeners.delete(notify);
  }, liveModels);
}
