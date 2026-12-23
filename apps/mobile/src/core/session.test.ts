import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { rm } from "node:fs/promises";
import { resolve } from "node:path";
import { fixture } from "../../../../scripts/fixture";
import { startHost } from "../../../../packages/host";
import { startRelay } from "../../../../packages/remote/relay";
import type { AccessAction, AccessReply } from "../../../../packages/remote/types";
import type { Info, State } from "../../../../packages/protocol";
import { computerStore, lookUp, pair, signOut, type Computer, type Vault } from "./computers";
import { readLink, type PairingLink } from "./link";
import { reach, type Net, type Platform } from "./net";
import { openSession, type Session, type View } from "./session";

/*
 * The phone against a real host with a fake agent, over the network and over a relay. Bun's fetch
 * and WebSocket send no Origin, as a phone's do not.
 */
setDefaultTimeout(20_000);
const accessKey = "a-key-only-for-these-tests";
let project: Awaited<ReturnType<typeof fixture>>;
let host: ReturnType<typeof startHost>;
let relay: ReturnType<typeof startRelay>;
let ends: (() => unknown)[] = [];
let prompts: string[] = [];
let hold = Promise.withResolvers<void>();
let port = 0;
const urls: string[] = [];
const platform: Platform = {
  fetch(url, init) {
    urls.push(url);
    return fetch(url, init);
  },
  WebSocket: class extends WebSocket {
    constructor(url: string, protocols?: string | string[]) {
      super(url, protocols);
      urls.push(url);
    }
  } as typeof WebSocket,
};
const start = () =>
  startHost({
    ...project,
    assets: resolve(import.meta.dir, "../../../../examples/frontend"),
    remote: {
      profile: project.profile,
      bind: { lan: "127.0.0.1", port },
      exec: async () => {
        throw Error("not found");
      },
    },
    run: async (input, emit) => {
      const asked = input.prompt.split("Current request:\n").at(-1)!;
      prompts.push(asked);
      emit({ type: "session", value: "s-" + prompts.length });
      emit({ type: "text", value: "You said " + asked });
      if (asked === "hold") await hold.promise;
      if (asked === "wait")
        await new Promise<void>((done) => input.signal.addEventListener("abort", () => done()));
      if (asked === "big") emit({ type: "text", value: "x".repeat(2_000_000) });
      if (asked === "fail") throw Error("It broke");
      if (asked === "approve") {
        const { allow } = await input.ask!({ id: "a1", name: "Command", detail: "bun test" });
        emit({ type: "text", value: allow ? " and approved" : " and declined" });
      }
      if (asked === "question") {
        const questions = [{ question: "Which one?", options: [{ label: "Left" }, { label: "Right" }] }];
        const { answers } = await input.ask!({ id: "q1", name: "Question", detail: "", questions });
        emit({ type: "text", value: " and picked " + answers!["Which one?"] });
      }
    },
  });
beforeEach(async () => {
  project = await fixture();
  prompts = [];
  ends = [];
  urls.length = 0;
  port = 0;
  hold = Promise.withResolvers();
  relay = startRelay({ accessKey, port: 0 });
  host = start();
});
afterEach(async () => {
  hold.resolve();
  for (const end of ends.reverse()) await end();
  await host.close();
  await relay.stop();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
async function local<T>(method: string, ...args: unknown[]): Promise<T> {
  const response = await fetch(host.origin + "/api/" + method, {
    method: "POST",
    headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
    body: JSON.stringify(args),
  });
  if (!response.ok) throw Error(await response.text());
  return response.json();
}
const access = (action: AccessAction) => local<AccessReply>("access", action);
const saved = async () => (await local<Info>("init")).state;
async function link(way: "network" | "relay"): Promise<PairingLink> {
  if (way === "relay") await access({ type: "relay", url: relay.url, key: accessKey });
  // Setting it again would start the gateway anew and cut off who is connected.
  else if ((await access({ type: "snapshot" })).network === "off")
    await access({ type: "network", mode: "lan" });
  const { links } = (await access({ type: "code" })).code!;
  return readLink(links.find(({ kind }) => (kind === "relay") === (way === "relay"))!.url);
}
/** Settles when the view is as `is` wants it. */
function until(session: Session, is: (view: View) => unknown) {
  return new Promise<View>((resolve) => {
    const look = () => {
      if (!is(session.get())) return;
      stop();
      resolve(session.get());
    };
    const stop = session.watch(look);
    look();
  });
}
function open(computer: Computer, net: Net = reach(computer, platform)) {
  const ended = Promise.withResolvers<void>();
  const session = openSession(computer, net, { ended: ended.resolve });
  ends.push(session.close);
  return Object.assign(session, { ended: ended.promise });
}
async function phone(way: "network" | "relay" = "network") {
  const computer = await pair(await link(way), "Phone", platform);
  const session = open(computer);
  await until(session, (view) => view.phase === "ready");
  return session;
}
const messagesOf = (view: Pick<State, "threads">, id: string) =>
  view.threads.find((thread) => thread.id === id)!.messages.map(({ role, text }) => [role, text]);
const idle = (id: string) => (view: View) =>
  !view.busy[id] && view.threads.find((thread) => thread.id === id)?.messages.at(-1)?.finishedAt;
const savedWith = async (session: Session, id: string, text: string) => {
  for (;;) {
    const state = await saved();
    if (state.threads.find((thread) => thread.id === id)?.messages.some((item) => item.text === text))
      return state;
    await until(session, () => true);
    await Bun.sleep(20);
  }
};

for (const way of ["network", "relay"] as const)
  test(`over the ${way}: pair, read, send, answer, approve, stop`, async () => {
    const where = await link(way);
    expect(await lookUp(where, platform)).toBe((await access({ type: "snapshot" })).label);
    const computer = await pair(where, "Phone", platform);
    expect(computer.relayKey).toBe(where.relayKey);
    expect((await access({ type: "snapshot" })).devices).toMatchObject([{ name: "Phone", kind: "app" }]);
    await expect(pair(where, "Phone", platform)).rejects.toThrow("wrong, expired or already used");

    const session = open(computer);
    const view = await until(session, (view) => view.phase === "ready");
    const { id } = view.threads.find((thread) => thread.title === "Add keyboard shortcuts")!;
    await session.send(id, "hello");
    await until(session, idle(id));
    expect(messagesOf(session.get(), id)).toEqual([
      ["user", "hello"],
      ["assistant", "You said hello"],
    ]);
    await session.send(id, "approve");
    await until(session, (view) => view.busy[id] === "Needs approval");
    expect(session.get().requests[id]).toMatchObject([{ name: "Command", detail: "bun test" }]);
    await session.respond(id, "a1", { allow: true });
    await until(session, idle(id));
    expect(messagesOf(session.get(), id).at(-1)).toEqual(["assistant", "You said approve and approved"]);
    await expect(session.respond(id, "a1", { allow: true })).rejects.toThrow("no longer active");
    await session.send(id, "question");
    await until(session, (view) => view.requests[id]?.length);
    await session.respond(id, "q1", { allow: true, answers: { "Which one?": "Right" } });
    await until(session, idle(id));
    expect(messagesOf(session.get(), id).at(-1)![1]).toEndWith("picked Right");
    await session.send(id, "wait");
    await session.stop(id);
    await until(session, (view) => !view.busy[id]);
    expect(messagesOf(session.get(), id).at(-1)).toEqual(["error", "Stopped"]);
    // More than one window of the relay's flow control.
    await session.send(id, "big");
    const big = await until(session, idle(id));
    expect(messagesOf(big, id).at(-1)![1]).toHaveLength("You said big".length + 2_000_000);

    // The computer has all of it, and the other threads are as they were.
    const state = await savedWith(session, id, "You said hello");
    expect(state.threads).toHaveLength(view.threads.length);
    expect(messagesOf(state, id).slice(0, 2)).toEqual([
      ["user", "hello"],
      ["assistant", "You said hello"],
    ]);
    // Neither the session nor the code is in an address, where logs would keep it.
    for (const url of urls) {
      expect(url).not.toContain(computer.token);
      expect(url).not.toContain(where.code);
    }
  });

test("a thread started on the phone runs with what was picked, and the computer lists it", async () => {
  const session = await phone();
  const [{ id: project }] = session.get().projects;
  expect(session.fresh(project)).toMatchObject({ provider: "codex", access: "full-access" });
  const id = await session.start({
    project,
    provider: "claude",
    model: "claude-opus-5-5",
    access: "approval-required",
    text: "Look around\nand report",
  });
  await until(session, idle(id));
  // Until the phone has saved it, the computer only has what its journal knows.
  let state = await saved();
  while (!state.threads.find((thread) => thread.id === id)?.model) state = await saved();
  expect(state.threads.find((thread) => thread.id === id)).toMatchObject({
    title: "Look around",
    provider: "claude",
    model: "claude-opus-5-5",
    access: "approval-required",
  });
});

test("a turn from another screen is followed, and what waits behind it runs once", async () => {
  const [one, two] = [await phone(), await phone()];
  const { id } = one.get().threads[1];
  await one.send(id, "hold");
  await until(two, (view) => view.busy[id] === "Streaming…");
  // Codex reads nothing while it works, so this waits.
  await two.send(id, "after");
  await until(one, (view) => view.threads.find((thread) => thread.id === id)!.queue?.length);
  hold.resolve();
  for (const session of [one, two])
    await until(session, (view) => idle(id)(view) && messagesOf(view, id).length === 4);
  for (const session of [one, two])
    expect(messagesOf(session.get(), id)).toEqual([
      ["user", "hold"],
      ["assistant", "You said hold"],
      ["user", "after"],
      ["assistant", "You said after"],
    ]);
  expect(prompts).toEqual(["hold", "after"]);
});

test("a revoked phone is out at once, shows nothing any more and forgets nothing by itself", async () => {
  const session = await phone();
  const { id } = session.get().threads[1];
  await session.send(id, "wait");
  await access({ type: "revoke", id: (await access({ type: "snapshot" })).devices[0].id });
  await session.ended;
  expect(session.get()).toMatchObject({ phase: "ended", threads: [], projects: [], requests: {} });
  await expect(session.call("projects")).rejects.toThrow("not paired");
  // Opening it again with the old session ends the same way.
  const again = open(session.computer);
  await again.ended;
  expect(again.get().threads).toEqual([]);
  // The turn is the computer's, and goes on.
  expect(await local("cancel", id)).toBeTrue();
});

test("a broken connection fails no turn and sends no message twice", async () => {
  const computer = await pair(await link("network"), "Phone", platform);
  const direct = reach(computer, platform);
  let broken = false;
  let cut: (() => void)[] = [];
  // A network that can go away, with everything that is open on it.
  const flaky: Net = {
    async request(request) {
      if (broken) throw Error("offline");
      const stop = new AbortController();
      cut.push(() => stop.abort());
      request.signal?.addEventListener("abort", () => stop.abort());
      return direct.request({ ...request, signal: stop.signal });
    },
    listen(path, protocols, events) {
      const socket = direct.listen(path, protocols, events);
      cut.push(() => (socket.close(), events.close(1006)));
      return socket;
    },
  };
  const session = open(computer, flaky);
  await until(session, (view) => view.phase === "ready");
  const { id } = session.get().threads[1];
  await session.send(id, "hold");
  broken = true;
  for (const end of cut.splice(0)) end();
  await until(session, (view) => view.phase === "offline" && view.busy[id] === "Reconnecting…");
  await expect(session.send(session.get().threads[2].id, "lost")).rejects.toThrow("Nothing was sent");
  hold.resolve();
  broken = false;
  session.resume();
  await until(session, idle(id));
  expect(messagesOf(session.get(), id)).toEqual([
    ["user", "hold"],
    ["assistant", "You said hold"],
  ]);
  expect(prompts).toEqual(["hold"]);
});

test("an answer that gets lost on the way takes back nothing others did, and loses nothing typed here", async () => {
  const desk = await phone();
  const computer = await pair(await link("network"), "Phone", platform);
  const direct = reach(computer, platform);
  let lose = false;
  const lossy: Net = {
    ...direct,
    async request(request) {
      const answer = await direct.request(request);
      // The computer answered, and the network went away before the phone heard it.
      if (lose && request.path === "/api/sync") {
        lose = false;
        await answer.text();
        throw Error("offline");
      }
      return answer;
    },
  };
  const session = open(computer, lossy);
  await until(session, (view) => view.phase === "ready");
  const { id } = session.get().threads[1];
  await session.send(id, "hold");
  await until(desk, (view) => view.busy[id]);
  const other = session.get().threads[2].id;
  lose = true;
  await desk.send(other, "hello");
  await until(desk, idle(other));
  // Typed right then, before the phone has loaded again.
  await session.send(id, "after");
  await until(session, (view) => view.phase !== "ready");
  await until(session, (view) => view.phase === "ready" && idle(other)(view));
  await until(desk, (view) => view.threads.find((thread) => thread.id === id)!.queue?.length === 1);
  hold.resolve();
  await until(session, (view) => idle(id)(view) && messagesOf(view, id).length === 4);
  await session.send(other, "more");
  await until(session, idle(other));
  await until(desk, (view) => idle(other)(view) && messagesOf(view, other).length === 4);
  expect(prompts).toEqual(["hold", "hello", "after", "more"]);
});

test("after a restart of the computer's W Code the phone loads again by itself", async () => {
  const session = await phone();
  const { id } = session.get().threads[1];
  await session.send(id, "hello");
  await savedWith(session, id, "You said hello");
  port = Number(new URL(session.computer.url).port);
  await host.close();
  await until(session, (view) => view.phase === "offline");
  host = start();
  await until(session, (view) => view.phase === "ready");
  expect(messagesOf(session.get(), id)).toHaveLength(2);
  await session.send(id, "again");
  await until(session, idle(id));
  expect(messagesOf(session.get(), id)).toHaveLength(4);
});

test("the session is not sent to another computer that took the address", async () => {
  const computer = await pair(await link("network"), "Phone", platform);
  const seen: string[] = [];
  const other = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      seen.push(new URL(request.url).pathname + (request.headers.get("authorization") ?? ""));
      if (new URL(request.url).pathname === "/redirect") return Response.redirect("/elsewhere");
      return Response.json({ id: "another-computer", label: "Desk", key: "k", protocol: 1 });
    },
  });
  ends.push(() => other.stop(true));
  const session = open({ ...computer, url: "http://127.0.0.1:" + other.port });
  const view = await until(session, (view) => view.phase === "offline");
  expect(view.problem).toContain("Another computer answers");
  expect(seen).toEqual(["/.well-known/w-code-bun"]);
  // Nor to where a redirect leads.
  const net = reach({ url: "http://127.0.0.1:" + other.port }, platform);
  await expect(net.request({ path: "/redirect", headers: { authorization: "x" } })).rejects.toThrow();
  expect(seen.slice(1)).toEqual(["/redirectx"]);
  // Behind a relay, the key in the link decides.
  const where = await link("relay");
  await expect(lookUp({ ...where, relayKey: "A".repeat(43) }, platform)).rejects.toThrow(
    "Could not reach",
  );
});

test("a failed turn says why, and a thread can be reopened", async () => {
  const session = await phone();
  const { id } = session.get().threads[1];
  await session.send(id, "fail");
  await until(session, (view) => !view.busy[id]);
  expect(messagesOf(session.get(), id).at(-1)).toEqual(["error", "It broke"]);
  expect(
    session
      .get()
      .threads.find((thread) => thread.id === id)!
      .messages.at(-1)!.stoppedByUser,
  ).toBeFalse();
});

test("secure storage holds each computer by itself, and nothing of one that was removed", async () => {
  const entries = new Map<string, string>();
  const vault: Vault = {
    get: async (key) => entries.get(key) ?? null,
    set: async (key, value) => void entries.set(key, value),
    remove: async (key) => void entries.delete(key),
  };
  const store = computerStore(vault);
  const computer = (id: string): Computer => ({
    id,
    label: id,
    url: "https://x.example",
    token: "secret-" + id,
  });
  // Both at once, as two pairings could be.
  await Promise.all([store.save(computer("a")), store.save(computer("b"))]);
  expect((await store.save({ ...computer("a"), label: "Desk" })).map((item) => item.label)).toEqual([
    "Desk",
    "b",
  ]);
  expect(await store.remove("a")).toEqual([computer("b")]);
  expect([...entries.values()].join()).not.toContain("secret-a");
});

test("signing out ends the session at the computer", async () => {
  const session = await phone();
  await signOut(session.computer, platform);
  await session.ended;
  expect((await access({ type: "snapshot" })).devices).toEqual([]);
});
