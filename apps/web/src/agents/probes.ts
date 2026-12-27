import { useSyncExternalStore } from "react";
import type { CliInfo } from "@w-code/agents/clis";
import * as Effect from "effect/Effect";
import { runtime } from "../app/api";
import { callEffect } from "../app/transport";
const read = new Map<string, { at: number; info?: CliInfo }>();
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Asks the account's CLI for its version and sign-in. No model is called. */
export const readCliEffect = Effect.fn("Provider.readCli")(function* (id: string) {
  const request = { ...read.get(id), at: Date.now() };
  read.set(id, request);
  const info = yield* callEffect("cliInfo", id).pipe(Effect.orElseSucceed(() => undefined));
  if (read.get(id) !== request) return;
  read.set(id, { at: Date.now(), info });
  snapshot = new Map(read);
  for (const listener of listeners) listener();
});
export const readCli = (id: string) => runtime.runPromise(readCliEffect(id));

export function useHealthSnapshot() {
  return useSyncExternalStore(subscribe, () => snapshot);
}
let snapshot = new Map(read);

export const lastProbe = (id: string) => read.get(id);
