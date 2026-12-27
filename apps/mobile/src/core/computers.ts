import * as Context from "effect/Context";
import * as Layer from "effect/Layer";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import { Gateway, gatewayLayer, NetworkError, networkError, readJson, timed } from "./gateway";
import type { HostDescriptor, PairReply } from "@w-code/remote/types";
import type { Address, PairingLink } from "./link";
import { reach, type Net, type Platform } from "./net";

/** A computer this phone is paired with. `token` is the session: whoever has it can run commands there. */
export type Computer = Address & {
  id: string;
  label: string;
  token: string;
  /** Whether the user wants alerts from it on this phone. */
  alerts?: boolean;
};
/** The phone's secure storage. */
export type Vault = {
  get: (key: string) => Promise<string | null>;
  set: (key: string, value: string) => Promise<void>;
  remove: (key: string) => Promise<void>;
};

const INDEX = "computers";
const keyOf = (id: string) => "computer." + id;
/** Hosts name themselves with a UUID. It becomes part of a storage key. */
const isId = (id: unknown): id is string => typeof id === "string" && /^[\w-]{8,64}$/.test(id);

/** The paired computers. Each has an entry of its own, since secure storage limits their size. */
function makeStore(vault: Vault) {
  // One change at a time, or two would write the index over each other.
  const lock = Semaphore.makeUnsafe(1);
  const inTurn = lock.withPermits(1);
  const access = <A>(work: () => Promise<A>) =>
    Effect.tryPromise({ try: work, catch: (cause) => new VaultError({ cause }) });
  const decode = <A>(text: string) =>
    Effect.try({ try: () => JSON.parse(text) as A, catch: (cause) => new VaultError({ cause }) });
  const ids = Effect.gen(function* () {
    return yield* decode<string[]>((yield* access(() => vault.get(INDEX))) ?? "[]");
  });
  const list = Effect.gen(function* () {
    const entries = yield* Effect.forEach(yield* ids, (id) => access(() => vault.get(keyOf(id))), {
      concurrency: "unbounded",
    });
    const computers: Computer[] = [];
    for (const entry of entries) if (entry) computers.push(yield* decode<Computer>(entry));
    return computers;
  });
  return {
    list: () => inTurn(list),
    save: (computer: Computer) =>
      inTurn(
        Effect.gen(function* () {
          yield* access(() => vault.set(keyOf(computer.id), JSON.stringify(computer)));
          const known = yield* ids;
          if (!known.includes(computer.id))
            yield* access(() => vault.set(INDEX, JSON.stringify([...known, computer.id])));
          return yield* list;
        }),
      ),
    remove: (id: string) =>
      inTurn(
        Effect.gen(function* () {
          yield* access(() => vault.remove(keyOf(id)));
          const kept = (yield* ids).filter((known) => known !== id);
          yield* access(() => vault.set(INDEX, JSON.stringify(kept)));
          return yield* list;
        }),
      ),
  };
}
class VaultError extends Data.TaggedError("VaultError")<{ cause: unknown }> {
  override get message() {
    return this.cause instanceof Error ? this.cause.message : "Could not read the secure storage.";
  }
}
export class PairedComputers extends Context.Service<PairedComputers, ReturnType<typeof makeStore>>()(
  "@w-code/mobile/PairedComputers",
) {}
export const computerLayer = (vault: Vault) => Layer.succeed(PairedComputers, makeStore(vault));

/** Public Promise adapter for secure storage. */
export function computerStore(vault: Vault) {
  const store = makeStore(vault);
  return {
    list: () => Effect.runPromise(store.list()),
    save: (computer: Computer) => Effect.runPromise(store.save(computer)),
    remove: (id: string) => Effect.runPromise(store.remove(id)),
  };
}
export type ComputerStore = ReturnType<typeof computerStore>;

/** Promise adapter for operations taking an AbortSignal. */
export function within<T>(
  work: (signal: AbortSignal) => Promise<T>,
  patience = 15_000,
  end?: AbortSignal,
) {
  return Effect.runPromise(timed(Effect.tryPromise({ try: work, catch: networkError }), patience), {
    signal: end,
  });
}

class PairingError extends Data.TaggedError("PairingError")<{ message: string }> {}
const invalid = (message: string) => Effect.fail(new PairingError({ message }));

/** Who answers there. Asked before a code or a session is sent. */
export const identify = Effect.gen(function* () {
  const net = yield* Gateway;
  const text = yield* Effect.gen(function* () {
    const answer = yield* net.request({ path: "/.well-known/w-code-bun", method: "GET" });
    if (answer.status !== 200)
      return yield* Effect.fail(new NetworkError({ message: "Invalid response" }));
    return yield* answer.text;
  }).pipe(
    Effect.scoped,
    timed,
    Effect.catch(() =>
      invalid(
        "Could not reach that computer. Check that both are on the same network, and its firewall.",
      ),
    ),
  );
  const found = yield* readJson<HostDescriptor>(text).pipe(
    Effect.catch(() => invalid("W Code does not answer there.")),
  );
  if (!isId(found?.id) || typeof found.label !== "string")
    return yield* invalid("W Code does not answer there.");
  if (found.protocol !== 1)
    return yield* invalid("That W Code is a different version. Update it and this app.");
  return found;
});
export const whoIs = (net: Net) => Effect.runPromise(identify.pipe(Effect.provide(gatewayLayer(net))));

const check = Effect.fn("Pairing.check")(function* (link: PairingLink) {
  const found = yield* identify;
  if (link.relayKey && found.key !== link.relayKey)
    return yield* invalid("Another computer answers there.");
  return found;
});
/** The name of the computer a link leads to, for the user to confirm. */
export const lookUp = (link: PairingLink, platform: Platform) =>
  Effect.runPromise(
    check(link).pipe(
      Effect.map((host) => host.label),
      Effect.provide(gatewayLayer(reach(link, platform))),
    ),
  );

/** Swaps the code for a session. */
const exchange = Effect.fn("Pairing.exchange")(function* (link: PairingLink, name: string) {
  const { code, ...address } = link;
  const { id } = yield* check(link);
  const net = yield* Gateway;
  const { status, text } = yield* Effect.gen(function* () {
    const answer = yield* net.request({
      path: "/pair",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, name, kind: "app" }),
    });
    return { status: answer.status, text: yield* answer.text };
  }).pipe(
    Effect.scoped,
    (work) => timed(work, 130_000),
    Effect.catch(() => invalid("The computer did not answer. Make a new code there and try again.")),
  );
  if (status !== 200) return yield* invalid(text || "The computer refused this request.");
  const { token, host } = yield* readJson<PairReply>(text);
  if (host.id !== id) return yield* invalid("Another computer answers there.");
  return { ...address, id, label: host.label, token };
});
export const pairEffect = (link: PairingLink, name: string, platform: Platform) =>
  exchange(link, name).pipe(Effect.provide(gatewayLayer(reach(link, platform))));

export function pair(link: PairingLink, name: string, platform: Platform): Promise<Computer> {
  return Effect.runPromise(pairEffect(link, name, platform));
}

/** Read the small response here so a caller interested only in status leaves no relay open. */
export const signOutEffect = (computer: Computer, platform: Platform) =>
  Effect.gen(function* () {
    const gateway = yield* Gateway;
    const answer = yield* gateway.request({
      path: "/sign-out",
      headers: { authorization: "Bearer " + computer.token },
    });
    const text = yield* answer.text;
    return {
      status: answer.status,
      text: async () => text,
      async *lines() {
        const lines = text.split("\n");
        if (!lines.at(-1)) lines.pop();
        yield* lines;
      },
    };
  }).pipe(Effect.scoped, timed, Effect.provide(gatewayLayer(reach(computer, platform))));

export const signOut = (computer: Computer, platform: Platform) =>
  Effect.runPromise(signOutEffect(computer, platform));
