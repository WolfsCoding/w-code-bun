import { useSyncExternalStore } from "react";
import { accountId, type AccountRef } from "@w-code/agents/accounts";
import * as Effect from "effect/Effect";
import { runtime } from "../app/api";
import { callEffect } from "../app/transport";
import type { Live } from "./models";

let live: Live = {};
const asked = new Map<string, AccountRef>();
const pending = new Map<string, { stop?: () => void }>();
const listeners = new Set<() => void>();
function show(next: Live) {
  live = next;
  for (const notify of listeners) notify();
}

function ask({ provider, account }: AccountRef) {
  const id = accountId({ provider, account });
  pending.get(id)?.stop?.();
  asked.set(id, { provider, account });
  const task: { stop?: () => void } = {};
  pending.set(id, task);
  task.stop = runtime.runCallback(
    callEffect("models", provider, account).pipe(
      Effect.match({
        onSuccess: (models) => show({ ...live, [id]: models.length ? models : undefined }),
        onFailure: () => {
          asked.delete(id);
        },
      }),
      Effect.ensuring(
        Effect.sync(() => {
          if (pending.get(id) === task) pending.delete(id);
        }),
      ),
    ),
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
  pending.get(id)?.stop?.();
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
