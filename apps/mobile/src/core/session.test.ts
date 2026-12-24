import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { fixture } from "../../../../scripts/fixtures/fixture";
import { startHost } from "../../../../packages/host";
import { startRelay } from "../../../../packages/remote/relay";
import type { AccessAction, AccessReply } from "../../../../packages/remote/types";
import type { Push } from "../../../../packages/remote/alerts";
import type { Info, State, Thread } from "../../../../packages/protocol";
import { isPreparation } from "../../../../packages/protocol/transcript";
import { computerStore, lookUp, pair, signOut, type Computer, type Vault } from "./computers";
import { attachFiles, ownText, sentFiles, type Picked } from "./files";
import { readLink, type PairingLink } from "./link";
import { rowsOf } from "./list";
import { reach, type Net, type Platform } from "./net";
import { openPhone, type AlertData, type Alerts, type Phone, type PhoneView } from "./phone";
import { openSession, type Session, type View } from "./session";

/*
 * The phone against a real host with a fake agent, over the network and over a relay. Bun's fetch
 * and WebSocket send no Origin, as an iPhone's do not.
 */
setDefaultTimeout(20_000);
const accessKey = "a-key-only-for-these-tests";
let project: Awaited<ReturnType<typeof fixture>>;
let host: ReturnType<typeof startHost>;
let relay: ReturnType<typeof startRelay>;
let ends: (() => unknown)[] = [];
let prompts: string[] = [];
let images: string[][] = [];
let hold = Promise.withResolvers<void>();
let port = 0;
let onPush = (_: Push) => {};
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
      push: async (pushes) => {
        for (const push of pushes) onPush(push);
        return pushes.map(() => ({ gone: false }));
      },
      exec: async () => {
        throw Error("not found");
      },
    },
    run: async (input, emit) => {
      const asked = input.prompt.split("Current request:\n").at(-1)!;
      prompts.push(asked);
      if (input.images?.length) images.push(input.images);
      emit({ type: "session", value: "s-" + prompts.length });
      emit({ type: "text", value: "You said " + asked });
      if (/^hold\b/.test(asked)) await hold.promise;
      if (asked === "wait")
        await new Promise<void>((done) => input.signal.addEventListener("abort", () => done()));
      if (asked === "big") emit({ type: "text", value: "x".repeat(2_000_000) });
      if (asked === "fail") throw Error("It broke");
      if (asked === "limit") {
        const step = { name: "Command", status: "completed" as const };
        emit({ type: "tool", value: { ...step, id: "own" } });
        emit({ type: "tool", value: { ...step, id: "theirs", agent: "helper" } });
        emit({ type: "limit", value: { window: "5h" } });
        throw Error("Limit reached");
      }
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
  images = [];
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
/**
 * What went wrong with `work`. `expect().rejects` runs the event loop inside itself, and with
 * WebSockets at both ends in one process that crashes Bun 1.4.3.
 */
const problemOf = (work: Promise<unknown>) =>
  work.then(
    () => "",
    (error: Error) => error.message,
  );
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
async function phoneOf(way: "network" | "relay" = "network") {
  const computer = await pair(await link(way), "Phone", platform);
  const session = open(computer);
  await until(session, (view) => view.phase === "ready");
  return session;
}
const messagesOf = (view: Pick<State, "threads">, id: string) =>
  view.threads.find((thread) => thread.id === id)!.messages.map(({ role, text }) => [role, text]);
const idle = (id: string) => (view: View) =>
  !view.busy[id] && view.threads.find((thread) => thread.id === id)?.messages.at(-1)?.finishedAt;
/** What the computer has, once another screen of it shows the thread as `is` wants it. */
const savedOnce = async (session: Session, id: string, is: (thread: Thread) => unknown) => {
  const desk = open(session.computer);
  await until(desk, ({ threads }) => threads.some((thread) => thread.id === id && is(thread)));
  return saved();
};
const says = (text: string) => (thread: Thread) => thread.messages.some((item) => item.text === text);

for (const way of ["network", "relay"] as const)
  test(`over the ${way}: pair, read, send, answer, approve, stop`, async () => {
    const where = await link(way);
    expect(await lookUp(where, platform)).toBe((await access({ type: "snapshot" })).label);
    const computer = await pair(where, "Phone", platform);
    expect(computer.relayKey).toBe(where.relayKey);
    expect((await access({ type: "snapshot" })).devices).toMatchObject([{ name: "Phone", kind: "app" }]);
    expect(await problemOf(pair(where, "Phone", platform))).toContain("wrong, expired or already used");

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
    expect(await problemOf(session.respond(id, "a1", { allow: true }))).toContain("no longer active");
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
    const state = await savedOnce(session, id, says("You said hello"));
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
  const session = await phoneOf();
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
  const state = await savedOnce(session, id, (thread) => thread.model);
  expect(state.threads.find((thread) => thread.id === id)).toMatchObject({
    title: "Look around",
    provider: "claude",
    model: "claude-opus-5-5",
    access: "approval-required",
  });
});

test("a turn that hits a limit looks as it does on the computer, without its subagents' steps", async () => {
  const session = await phoneOf();
  const { id } = session.get().threads[1];
  await session.send(id, "limit");
  await until(session, (view) => !view.busy[id]);
  const [, reply, error] = session.get().threads.find((thread) => thread.id === id)!.messages;
  expect(reply.steps!.filter((step) => !isPreparation(step)).map(({ id }) => id)).toEqual(["own"]);
  expect(error).toMatchObject({ role: "error", text: "Limit reached", limit: { window: "5h" } });
});

test("a turn from another screen is followed, and what waits behind it runs once", async () => {
  const [one, two] = [await phoneOf(), await phoneOf()];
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
  const session = await phoneOf();
  const { id } = session.get().threads[1];
  await session.send(id, "wait");
  await access({ type: "revoke", id: (await access({ type: "snapshot" })).devices[0].id });
  await session.ended;
  expect(session.get()).toMatchObject({ phase: "ended", threads: [], projects: [], requests: {} });
  expect(await problemOf(session.call("projects"))).toContain("not paired");
  // Opening it again with the old session ends the same way.
  const again = open(session.computer);
  await again.ended;
  expect(again.get().threads).toEqual([]);
  // The turn is the computer's, and goes on.
  const desk = await phoneOf();
  await until(desk, (view) => view.busy[id]);
  expect(await local("cancel", id)).toBeTrue();
  await until(desk, (view) => !view.busy[id]);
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
  expect(await problemOf(session.send(session.get().threads[2].id, "lost"))).toContain(
    "Nothing was sent",
  );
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
  const desk = await phoneOf();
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
  const session = await phoneOf();
  const { id } = session.get().threads[1];
  await session.send(id, "hello");
  await savedOnce(session, id, says("You said hello"));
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
  expect(await problemOf(net.request({ path: "/redirect", headers: { authorization: "x" } }))).not.toBe(
    "",
  );
  expect(seen.slice(1)).toEqual(["/redirectx"]);
  // Behind a relay, the key in the link decides.
  const where = await link("relay");
  expect(await problemOf(lookUp({ ...where, relayKey: "A".repeat(43) }, platform))).toContain(
    "Could not reach",
  );
});

const picked = (name: string, bytes: Uint8Array<ArrayBuffer>, image?: string): Picked => ({
  name,
  size: bytes.length,
  image,
  read: async (offset, length) => bytes.slice(offset, offset + length),
});
for (const way of ["network", "relay"] as const)
  test(`over the ${way}: a message brings files, which the agent gets as text, copies and pictures`, async () => {
    const session = await phoneOf(way);
    const { id, project } = session.get().threads[1];
    // More than one part, and more than a window of the relay's flow control.
    const large = new Uint8Array(5_000_000).map((_, i) => i * 7);
    const parts: number[] = [];
    const { added, failed } = await attachFiles(
      session,
      [
        picked("note.txt", new TextEncoder().encode("Buy milk")),
        picked("photo.jpg", Uint8Array.of(1, 0, 2), "data:image/jpeg;base64,AA=="),
        { ...picked("gone.bin", large), read: async () => Promise.reject(Error("It is gone.")) },
        picked("film.bin", large),
      ],
      [],
      (part) => parts.push(part),
    );
    expect(failed).toEqual(["gone.bin: It is gone."]);
    expect(added.map(({ name }) => name)).toEqual(["note.txt", "photo.jpg", "film.bin"]);
    expect(added[0]).toEqual({ name: "note.txt", text: "Buy milk" });
    expect(Buffer.from(large).equals(await readFile(added[2].file!))).toBeTrue();
    expect(parts.at(-1)).toBe(1);
    expect(parts).toEqual([...parts].sort((a, b) => a - b));

    await session.send(id, "", added);
    const view = await until(session, idle(id));
    expect(prompts[0]).toContain("without additional text");
    expect(prompts[0]).toContain('Attached file "note.txt":\nBuy milk');
    expect(prompts[0]).toContain(`[Attached image "photo.jpg" is saved at: ${added[1].file}]`);
    expect(images).toEqual([[added[1].file!]]);
    const [sent] = view.threads.find((thread) => thread.id === id)!.messages;
    expect(sentFiles(sent)).toEqual(added);
    expect(ownText(sent.text, sentFiles(sent))).toBe("");
    const state = await savedOnce(session, id, (thread) => thread.messages[0]?.files);
    expect(state.threads.find((thread) => thread.id === id)!.messages[0]).toMatchObject({
      text: "note.txt, photo.jpg, film.bin",
      files: ["note.txt", "photo.jpg", "film.bin"],
    });

    // A new thread takes them too, and so does one that waits.
    const started = await session.start({ ...session.fresh(project), text: "hold", files: added });
    await until(session, (view) => messagesOf(view, started)[1]?.[1]);
    await session.send(started, "after", [added[0]]);
    await until(
      session,
      ({ threads }) => threads.find((thread) => thread.id === started)?.queue?.length,
    );
    expect(prompts[1]).toStartWith("hold\n\nAttached file");
    hold.resolve();
    await until(session, (view) => idle(started)(view) && messagesOf(view, started).length === 4);
    expect(prompts[2]).toBe('after\n\nAttached file "note.txt":\nBuy milk');
  });

test("a list action reaches the computer, is taken back the same way, and survives a reload", async () => {
  const session = await phoneOf();
  const { id } = session.get().threads[1];
  session.place(id, { settled: true, settledAt: 5 });
  const settled = await savedOnce(session, id, (thread) => thread.settled);
  expect(settled.threads.find((thread) => thread.id === id)).toMatchObject({ settledAt: 5 });
  expect(await problemOf(session.send(id, "hello"))).toContain("takes no messages");
  session.place(id, { settled: false, settledAt: undefined });
  await savedOnce(session, id, (thread) => !thread.settled);
  port = Number(new URL(session.computer.url).port);
  await host.close();
  await until(session, (view) => view.phase === "offline");
  session.place(id, { title: "Named while offline" });
  host = start();
  await until(session, (view) => view.phase === "ready");
  await savedOnce(session, id, (thread) => thread.title === "Named while offline");
});

test("a failed turn says why", async () => {
  const session = await phoneOf();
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

/** The app as it is on a phone, with what the system would do in its hands. */
async function app(entries = new Map<string, string>(), tapped?: AlertData) {
  const dismissed: string[] = [];
  let tap = (_: AlertData) => {};
  let isShown = (_: AlertData): boolean => false;
  const alerts: Alerts = {
    address: async () => "ExponentPushToken[abcdefgh12345678]",
    onTap(open) {
      tap = open;
      if (tapped) open(tapped);
    },
    hideWhile: (is) => (isShown = is),
    async dismiss(is) {
      for (const host of [...entries.keys()]) if (is({ host, thread: "t" })) dismissed.push(host);
    },
  };
  const phone = openPhone({ vault: vaultOf(entries), platform, alerts, name: "Phone" });
  ends.push(phone.close);
  await phone.loading;
  const ready = async () => {
    await Promise.all(
      phone.get().sessions.map((session) => until(session, (view) => view.phase === "ready")),
    );
    return phone.get().sessions;
  };
  return { phone, entries, ready, tap: (alert: AlertData) => tap(alert), isShown: () => isShown };
}
const settled = (phone: Phone, is: (view: PhoneView) => unknown) =>
  new Promise<void>((resolve) => {
    const look = () => {
      if (!is(phone.get())) return;
      stop();
      resolve();
    };
    const stop = phone.watch(look);
    look();
  });

test("an alert names nothing, and a tap opens the app at its thread, also when that starts the app", async () => {
  const { phone, entries, ready, tap, isShown } = await app();
  await phone.add(await link("network"));
  const [session] = await ready();
  const { id, title } = session.get().threads[1];
  const host = session.computer.id;
  await phone.setAlerts(host, true);
  expect(phone.get()).toMatchObject({ alertModes: { [host]: "off" }, computers: [{ alerts: true }] });

  await access({ type: "alerts", mode: "private" });
  const pushed = new Promise<Push>((resolve) => (onPush = resolve));
  await session.send(id, "hello");
  const push = await pushed;
  expect(push).toMatchObject({ title: "W Code", body: "An agent finished." });
  expect(JSON.stringify(push)).not.toContain(title);
  expect(JSON.stringify(push)).not.toContain(phone.get().computers[0].token);

  tap(push.data);
  expect(phone.get().stack).toEqual([{ name: "threads" }, { name: "thread", host, id }]);
  // Nothing rings for what the user looks at.
  expect(isShown()(push.data)).toBeTrue();
  expect(isShown()({ ...push.data, thread: "other" })).toBeFalse();
  phone.back();
  expect(isShown()(push.data)).toBeFalse();
  // An alert of a computer this phone does not know opens nothing.
  tap({ host: "unknown-host", thread: id });
  expect(phone.get().stack).toEqual([{ name: "threads" }]);

  phone.close();
  const again = await app(entries, push.data);
  expect(again.phone.get().stack.at(-1)).toEqual({ name: "thread", host, id });
});

test("two computers are connected at once, and one that goes away leaves the other alone", async () => {
  const { phone, ready } = await app();
  await phone.add(await link("network"));
  const first = { project, host, port };
  project = await fixture();
  port = 0;
  host = start();
  ends.push(async () => {
    await first.host.close();
    await rm(first.project.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  await phone.add(await link("network"));
  const [one, two] = await ready();
  const rows = rowsOf(phone.all.get());
  for (const { computer } of [one, two])
    expect(rows.filter(({ host }) => host === computer.id)).toHaveLength(5);
  const { id } = two.get().threads[1];
  await two.send(id, "hello");
  await until(two, idle(id));
  phone.show(one.computer.id);
  phone.go({ name: "thread", host: one.computer.id, id: one.get().threads[1].id });
  // The host that is current now is the second one.
  await access({ type: "revoke", id: (await access({ type: "snapshot" })).devices[0].id });
  await settled(phone, (view) => view.notice);
  expect(phone.get()).toMatchObject({ only: one.computer.id, stack: [{ name: "threads" }, {}] });
  expect(phone.get().sessions).toEqual([one]);
  expect(rowsOf(phone.all.get())).toHaveLength(5);
  expect(one.get().phase).toBe("ready");
});

test("a phone that is revoked forgets the computer, and gets no more alerts", async () => {
  const { phone, entries, ready } = await app();
  await phone.add(await link("network"));
  const [session] = await ready();
  await phone.setAlerts(session.computer.id, true);
  await access({ type: "alerts", mode: "private" });
  const pushes: Push[] = [];
  onPush = (push) => pushes.push(push);
  const { devices } = await access({ type: "snapshot" });
  await access({ type: "revoke", id: devices[0].id });
  await settled(phone, (view) => view.notice);
  expect(phone.get()).toMatchObject({ computers: [], sessions: [], alertModes: {} });
  expect(phone.all.get()).toEqual([]);
  expect([...entries.values()]).toEqual(["[]"]);

  const desk = await phoneOf();
  const { id } = desk.get().threads[1];
  await desk.send(id, "hello");
  await until(desk, idle(id));
  await desk.send(id, "again");
  await until(desk, idle(id));
  expect(pushes).toEqual([]);
});

test("pairing the same computer again replaces the session, there too", async () => {
  const { phone, ready } = await app();
  await phone.add(await link("network"));
  await ready();
  const [before] = phone.get().computers;
  await phone.setAlerts(before.id, true);
  await phone.add(await link("network"));
  await ready();
  const { computers } = phone.get();
  expect(computers).toMatchObject([{ id: before.id, alerts: true }]);
  expect(computers[0].token).not.toBe(before.token);
  expect((await access({ type: "snapshot" })).devices).toHaveLength(1);
  await phone.signOut(before.id);
  expect(phone.get()).toMatchObject({ computers: [], notice: "" });
  expect((await access({ type: "snapshot" })).devices).toEqual([]);
});

const vaultOf = (entries: Map<string, string>): Vault => ({
  get: async (key) => entries.get(key) ?? null,
  set: async (key, value) => void entries.set(key, value),
  remove: async (key) => void entries.delete(key),
});
test("secure storage holds each computer by itself, and nothing of one that was removed", async () => {
  const entries = new Map<string, string>();
  const vault = vaultOf(entries);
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
  const session = await phoneOf();
  await signOut(session.computer, platform);
  await session.ended;
  expect((await access({ type: "snapshot" })).devices).toEqual([]);
});
