import { useSyncExternalStore } from "react";
import { accountId, type AccountRef } from "../../../packages/agents/accounts";
import { call } from "../app/api";
import type { Live } from "./models";

let live: Live = {};
const asked = new Map<string, AccountRef>();
const listeners = new Set<() => void>();
function show(next: Live) {
  live = next;
  for (const notify of listeners) notify();
}

function ask({ provider, account }: AccountRef) {
  const id = accountId({ provider, account });
  asked.set(id, { provider, account });
  call("models", provider, account).then(
    (models) => show({ ...live, [id]: models.length ? models : undefined }),
    () => asked.delete(id),
  );
}
/** Asks an account's CLI for its models once. The host keeps the answer. */
export function loadModels(ref: AccountRef) {
  if (!asked.has(accountId(ref))) ask(ref);
}
/** The host adds the custom and hidden models of the settings, which have changed. */
export function reloadModels() {
  for (const ref of [...asked.values()]) ask(ref);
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
