import type { HostDescriptor, PairReply } from "../../../../packages/remote/types";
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
export function computerStore(vault: Vault) {
  // One change at a time, or two would write the index over each other.
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>) => {
    const next = last.then(work, work);
    last = next.catch(() => {});
    return next;
  };
  const ids = async (): Promise<string[]> => JSON.parse((await vault.get(INDEX)) ?? "[]");
  const list = async () => {
    const entries = await Promise.all((await ids()).map((id) => vault.get(keyOf(id))));
    return entries.flatMap((entry) => (entry ? [JSON.parse(entry) as Computer] : []));
  };
  return {
    list: () => inTurn(list),
    /** Adds a computer, or replaces the one with its id. */
    save: (computer: Computer) =>
      inTurn(async () => {
        await vault.set(keyOf(computer.id), JSON.stringify(computer));
        const known = await ids();
        if (!known.includes(computer.id))
          await vault.set(INDEX, JSON.stringify([...known, computer.id]));
        return list();
      }),
    remove: (id: string) =>
      inTurn(async () => {
        await vault.remove(keyOf(id));
        await vault.set(INDEX, JSON.stringify((await ids()).filter((known) => known !== id)));
        return list();
      }),
  };
}
export type ComputerStore = ReturnType<typeof computerStore>;

const PATIENCE = 15_000;
/** Aborts `work` when it takes too long or `end` says so. A dead network does not tell by itself. */
export async function within<T>(
  work: (signal: AbortSignal) => Promise<T>,
  patience = PATIENCE,
  end?: AbortSignal,
) {
  const stop = new AbortController();
  const abort = () => stop.abort();
  const timer = setTimeout(abort, patience);
  end?.addEventListener("abort", abort);
  try {
    return await work(stop.signal);
  } finally {
    clearTimeout(timer);
    end?.removeEventListener("abort", abort);
  }
}

/** Who answers there. Asked before a code or a session is sent. */
export async function whoIs(net: Net): Promise<HostDescriptor> {
  const text = await within(async (signal) => {
    const answer = await net.request({ path: "/.well-known/w-code-bun", method: "GET", signal });
    if (answer.status !== 200) throw Error();
    return answer.text();
  }).catch(() => {
    throw Error(
      "Could not reach that computer. Check that both are on the same network, and its firewall.",
    );
  });
  let found: Partial<HostDescriptor> = {};
  try {
    found = JSON.parse(text);
  } catch {
    // A web page, such as a hotel's sign-in.
  }
  if (!isId(found.id) || typeof found.label !== "string") throw Error("W Code does not answer there.");
  if (found.protocol !== 1) throw Error("That W Code is a different version. Update it and this app.");
  return found as HostDescriptor;
}
async function check(link: PairingLink, net: Net) {
  const found = await whoIs(net);
  if (link.relayKey && found.key !== link.relayKey) throw Error("Another computer answers there.");
  return found;
}
/** The name of the computer a link leads to, for the user to confirm. */
export const lookUp = async (link: PairingLink, platform: Platform) =>
  (await check(link, reach(link, platform))).label;

/** Swaps the code for a session. */
export async function pair(link: PairingLink, name: string, platform: Platform): Promise<Computer> {
  const { code, ...address } = link;
  const net = reach(address, platform);
  const { id } = await check(link, net);
  const { status, text } = await within(async (signal) => {
    const answer = await net.request({
      path: "/pair",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, name, kind: "app" }),
      signal,
    });
    return { status: answer.status, text: await answer.text() };
  }).catch(() => {
    throw Error("The computer did not answer. Make a new code there and try again.");
  });
  if (status !== 200) throw Error(text || "The computer refused this request.");
  const { token, host } = JSON.parse(text) as PairReply;
  if (host.id !== id) throw Error("Another computer answers there.");
  return { ...address, id, label: host.label, token };
}
/** Ends a session at the computer. */
export const signOut = (computer: Computer, platform: Platform) =>
  within((signal) =>
    reach(computer, platform).request({
      path: "/sign-out",
      headers: { authorization: "Bearer " + computer.token },
      signal,
    }),
  );
