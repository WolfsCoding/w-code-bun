import { useSyncExternalStore } from "react";
import { accountId, type AccountRef } from "../../../packages/agents/accounts";
import { call } from "../app/api";
import type { Live } from "./models";

let live: Live = {};
const asked = new Set<string>();
const listeners = new Set<() => void>();
function show(next: Live) {
  live = next;
  for (const notify of listeners) notify();
}

/** Asks an account's CLI for its models once. The host keeps the answer. */
export function loadModels({ provider, account }: AccountRef) {
  const id = accountId({ provider, account });
  if (asked.has(id)) return;
  asked.add(id);
  call("models", provider, account).then(
    (models) => models.length && show({ ...live, [id]: models }),
    () => asked.delete(id),
  );
}
/** An account that is started another way can have other models. */
export function forgetModels(id: string) {
  asked.delete(id);
  show({ ...live, [id]: undefined });
}

export const liveModels = () => live;

export function useLiveModels() {
  return useSyncExternalStore((notify) => {
    listeners.add(notify);
    return () => listeners.delete(notify);
  }, liveModels);
}
