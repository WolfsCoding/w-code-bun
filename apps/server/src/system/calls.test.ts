import { afterEach, beforeEach, expect, test } from "bun:test";
import { realpath, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { alive, kinds, packFrame, readFrame } from "@w-code/contracts/calls";
import { fixture } from "@w-code/testing/fixture";
import { startHost } from "..";
import { pageCalls } from "./calls";

let project: Awaited<ReturnType<typeof fixture>>;
let host: ReturnType<typeof startHost>;
let root: string;
beforeEach(async () => {
  project = await fixture();
  root = await realpath(project.root);
  host = startHost({
    ...project,
    assets: resolve(import.meta.dir, "../../../../examples/frontend"),
    run: async (input, emit) => {
      emit({ type: "text", value: input.prompt });
      if (input.prompt === "wait" && !input.signal.aborted)
        await new Promise((stop) => input.signal.addEventListener("abort", stop, { once: true }));
      input.signal.throwIfAborted();
    },
  });
});
afterEach(async () => {
  await host.close();
  await rm(project.profile, { recursive: true, force: true });
});

function connect(origin = host.origin, token = new URL(host.url).hash.slice(1)) {
  const socket = new WebSocket(host.origin.replace("http", "ws") + "/api/calls?page=p", {
    protocols: ["w-code", token],
    headers: { origin },
  } as unknown as string[]);
  socket.binaryType = "arraybuffer";
  const ready = Promise.withResolvers<void>();
  const answers = new Map<number, { status: number; text: string; end: () => void }>();
  socket.onclose = () => ready.reject(Error("closed"));
  socket.onmessage = ({ data }) => {
    const { id, kind, data: part } = readFrame(data);
    const answer = answers.get(id);
    if (kind === kinds.ready) ready.resolve();
    if (kind === kinds.status) answer!.status = Number(new TextDecoder().decode(part));
    if (kind === kinds.part) answer!.text += new TextDecoder().decode(part);
    if (kind === kinds.end) answer!.end();
  };
  let last = 0;
  return {
    socket,
    ready: ready.promise,
    /** Resolves with the whole answer. */
    call(name: string, args: unknown) {
      const { promise, resolve } = Promise.withResolvers<{ status: number; text: string }>();
      const answer = { status: 0, text: "", end: () => resolve(answer) };
      answers.set(++last, answer);
      socket.send(JSON.stringify({ id: last, call: name, args }));
      return promise;
    },
  };
}

test("answers many calls at once over one socket, with the status a request would get", async () => {
  const page = connect();
  await page.ready;
  const job = { workspace: root, provider: "codex", access: "read-only", prompt: "wait" };
  const turns = Array.from({ length: 12 }, (_, n) => page.call("run", { ...job, id: "t" + n }));
  const file = await page.call("read", [root, "src/project.ts"]);
  expect(file.status).toBe(200);
  expect(JSON.parse(file.text).text).toContain("interface Project");
  expect(await page.call("read", [root, "../state.sqlite"])).toMatchObject({
    status: 400,
    text: "Invalid workspace path",
  });
  expect((await page.call("toString", [])).status).toBe(400);
  // A page the host does not know has to load again.
  expect((await page.call("sync", [])).status).toBe(409);
  for (let n = 0; n < turns.length; n++)
    expect((await page.call("cancel", ["t" + n])).text).toBe("true");
  for (const { status, text } of await Promise.all(turns)) {
    expect(status).toBe(200);
    expect(text).toContain("Stopped");
  }
  page.socket.close();
});

test("tells a page that asks that it is still there", async () => {
  const token = new URL(host.url).hash.slice(1);
  await fetch(host.origin + "/api/init", {
    method: "POST",
    headers: { origin: host.origin, authorization: "Bearer " + token, "x-w-code-page": "p" },
    body: "[]",
  });
  const socket = new WebSocket(host.origin.replace("http", "ws") + "/api/live?page=p", {
    protocols: ["w-code", token],
    headers: { origin: host.origin },
  } as unknown as string[]);
  const heard = new Promise((resolve) => (socket.onmessage = ({ data }) => resolve(data)));
  socket.onopen = () => socket.send(alive);
  expect(await heard).toBe(alive);
  socket.close();
});

test("only opens for this session's own page", async () => {
  await expect(connect(host.origin, "wrong").ready).rejects.toThrow("closed");
  await expect(connect("http://other.invalid").ready).rejects.toThrow("closed");
});

test("holds a large answer back while the page is slow, and lets go of one it stopped", async () => {
  const sent: ReturnType<typeof readFrame>[] = [];
  let waiting = 0;
  const cancelled = Promise.withResolvers<void>();
  const calls = pageCalls(
    {
      getBufferedAmount: () => waiting,
      send(frame) {
        const bytes = frame as Uint8Array<ArrayBuffer>;
        waiting += bytes.length;
        sent.push(readFrame(bytes.buffer));
        return bytes.length;
      },
    },
    async (method) =>
      method === "endless"
        ? new Response(new ReadableStream({ cancel: () => cancelled.resolve() }))
        : new Response(new Uint8Array(8 * 1024 * 1024)),
  );
  calls.message(JSON.stringify({ id: 1, call: "large", args: [] }));
  const received = () =>
    sent.reduce((sum, { kind, data }) => sum + (kind === kinds.part ? data.length : 0), 0);
  while (sent.at(-1)?.kind !== kinds.end) {
    expect(waiting).toBeLessThan(2 * 1024 * 1024);
    waiting = 0;
    calls.drain();
    await new Promise(setImmediate);
  }
  expect(received()).toBe(8 * 1024 * 1024);

  calls.message(JSON.stringify({ id: 2, call: "endless", args: [] }));
  await new Promise(setImmediate);
  calls.message(JSON.stringify({ id: 2 }));
  await cancelled.promise;
  expect(packFrame(7, kinds.end)).toHaveLength(5);
});
