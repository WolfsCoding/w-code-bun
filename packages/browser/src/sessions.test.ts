import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Context, Effect, Exit, Layer, Scope } from "effect";
import { BrowserSessions, browserLayer, type BrowserSocket } from ".";
import { browserTools } from "./tools";
import { ChromiumLauncher, type CdpEvent, type Chromium } from "./chromium";

async function fixture(
  launch: (emit: (event: CdpEvent) => void) => Chromium,
  handshakeTimeoutMs?: number,
) {
  const folder = await mkdtemp(join(tmpdir(), "browser-sessions-"));
  const db = new Database(":memory:");
  const scope = Scope.makeUnsafe();
  const layer = browserLayer({
    db,
    folder: join(folder, "data"),
    token: "secret",
    ports: () => [],
  }).pipe(
    Layer.provide(
      Layer.succeed(ChromiumLauncher, {
        available: true,
        handshakeTimeoutMs,
        launch: (_, __, emit) => Effect.sync(() => launch(emit)),
      }),
    ),
  );
  const service = Context.get(
    await Effect.runPromise(Layer.buildWithScope(layer, scope)),
    BrowserSessions,
  );
  return {
    ...service,
    db,
    downloads: join(folder, "data-downloads"),
    async [Symbol.asyncDispose]() {
      await Effect.runPromise(Scope.close(scope, Exit.void));
      db.close();
      await rm(folder, { recursive: true, force: true });
    },
  };
}

test("a failed Chromium handshake releases its process before retrying", async () => {
  const events: string[] = [];
  await using browser = await fixture(() => {
    events.push("start");
    return {
      pid: 1,
      scale: 1,
      exited: new Promise(() => {}),
      send: async () => {
        throw Error("version failed");
      },
      close: async () => {
        events.push("close");
      },
    };
  });
  for (const id of ["one", "two"])
    await expect(browser.agent.open(id, "https://example.invalid", undefined)).rejects.toThrow(
      "version failed",
    );
  expect(events).toEqual(["start", "close", "start", "close"]);
});

test("early attachments stay with their own tab and a failed page setup releases only its target", async () => {
  let targets = 0;
  let closed = 0;
  const released: string[] = [];
  const navigated: [string | undefined, unknown][] = [];
  await using browser = await fixture((emit) => ({
    pid: 2,
    scale: 1,
    exited: new Promise(() => {}),
    async send(method, params, session) {
      if (method === "Browser.getVersion") return { userAgent: "HeadlessTest" };
      if (method === "Target.createTarget") {
        const targetId = String(++targets);
        emit({
          method: "Target.attachedToTarget",
          params: {
            sessionId: "session-" + targetId,
            targetInfo: { targetId, type: "page" },
          },
        });
        return { targetId };
      }
      if (method === "Page.enable" && session === "session-2") throw Error("setup failed");
      if (method === "Target.closeTarget") released.push(String(params?.targetId));
      if (method === "Page.navigate") navigated.push([session, params?.url]);
      return {};
    },
    close: async () => {
      closed++;
    },
  }));
  const tab = await browser.agent.open("one", "https://one.invalid/", undefined);
  await expect(browser.agent.open("two", "https://two.invalid/", undefined)).rejects.toThrow(
    "setup failed",
  );
  expect(released).toEqual(["2"]);
  expect(navigated).toEqual([["session-1", "https://one.invalid/"]]);
  expect(browser.agent.tabs("one").active).toBe(tab.state.id);
  await browser.close();
  await browser.close();
  expect(closed).toBe(1);
});

test("aborting an approval frees the thread for the next step without running the refused work", async () => {
  await using browser = await fixture(() => {
    throw Error("unexpected browser");
  });
  const { agent } = browser;
  const stop = new AbortController();
  const context = { access: "approval-required" as const, thread: "thread" };
  const events: string[] = [];
  const asking = agent.step(
    { ...context, signal: stop.signal },
    "first",
    {
      act: true,
      url: "https://example.invalid",
    },
    async () => events.push("first"),
  );
  const next = agent.step(context, "next", { act: false }, async () => events.push("next"));
  expect(agent.tabs("thread").ask?.action).toBe("first");
  expect(events).toBeEmpty();
  stop.abort();
  await expect(asking).rejects.toThrow("did not allow");
  await next;
  expect(agent.tabs("thread").ask).toBeUndefined();
  expect(events).toEqual(["next"]);
});

test("closing the service interrupts a tab waiting for its CDP session", async () => {
  const created = Promise.withResolvers<void>();
  let closes = 0;
  await using browser = await fixture(() => ({
    pid: 3,
    scale: 1,
    exited: new Promise(() => {}),
    async send(method) {
      if (method === "Browser.getVersion") return { userAgent: "HeadlessTest" };
      if (method === "Target.createTarget") {
        created.resolve();
        return { targetId: "no-attachment" };
      }
      return {};
    },
    close: async () => {
      closes++;
    },
  }));
  const pending = browser.agent
    .open("waiting", "https://one.invalid/", undefined)
    .catch((error) => error);
  await created.promise;
  await browser.close();
  expect((await pending).message).toContain("browser closed");
  expect(closes).toBe(1);
});

test("aborting a step that is still resolving its label releases its permit", async () => {
  await using browser = await fixture(() => {
    throw Error("unexpected browser");
  });
  const stop = new AbortController();
  const context = { access: "full-access" as const, thread: "thread" };
  const entered = Promise.withResolvers<void>();
  const action = browser.agent.step(
    { ...context, signal: stop.signal },
    () => {
      entered.resolve();
      return new Promise(() => {});
    },
    { act: false },
    async () => {
      throw Error("unexpected step");
    },
  );
  await entered.promise;
  const next = browser.agent.step(context, "next", { act: false }, async () => 42);
  stop.abort();
  await expect(action).rejects.toThrow("stopped");
  expect(await next).toBe(42);
});

test("shutdown interrupts an unanswered Chromium handshake and awaits process release", async () => {
  const started = Promise.withResolvers<void>();
  const releasing = Promise.withResolvers<void>();
  const stopped = Promise.withResolvers<void>();
  await using browser = await fixture(() => ({
    pid: 3,
    scale: 1,
    exited: new Promise(() => {}),
    async send() {
      started.resolve();
      return new Promise(() => {});
    },
    close: async () => {
      releasing.resolve();
      await stopped.promise;
    },
  }));
  const pending = browser.agent.open("a", "https://one.invalid", undefined).catch((error) => error);
  await started.promise;
  let closed = false;
  const close = browser.close().then(() => {
    closed = true;
  });
  await releasing.promise;
  expect(closed).toBeFalse();
  stopped.resolve();
  await close;
  expect((await pending).message).toContain("browser closed");
});

function chromium(emit: (event: CdpEvent) => void, overrides: Partial<Chromium> = {}): Chromium {
  let targets = 0;
  return {
    pid: 1,
    scale: 1,
    exited: new Promise(() => {}),
    close: async () => {},
    async send(method) {
      if (method === "Browser.getVersion") return { userAgent: "HeadlessTest" };
      if (method === "Target.createTarget") {
        const targetId = String(++targets);
        emit({
          method: "Target.attachedToTarget",
          params: {
            sessionId: "session-" + targetId,
            targetInfo: { targetId, type: "page" },
          },
        });
        return { targetId };
      }
      return {};
    },
    ...overrides,
  };
}

const context = { access: "full-access" as const, thread: "thread" };

test("stopping browser_click while the pointer moves cannot send a late press into the next action", async () => {
  const moved = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const events: string[] = [];
  let active: AbortSignal | undefined;
  await using browser = await fixture((emit) => {
    const fake = chromium(emit);
    return {
      ...fake,
      async send(method, params, session, signal) {
        if (method === "Input.dispatchMouseEvent") {
          events.push(String(params?.type));
          if (params?.type === "mouseMoved") {
            active = signal;
            moved.resolve();
            await resume.promise;
          }
        }
        return fake.send(method, params, session);
      },
    };
  });
  await browser.agent.open(context.thread, "https://one.invalid", undefined);
  const stop = new AbortController();
  const click = browserTools(browser).find((tool) => tool.name === "browser_click")!;
  const pending = click.call({ ...context, signal: stop.signal }, { x: 10, y: 20 });
  await moved.promise;
  stop.abort();
  const next = browser.agent.step(context, "next", { act: true }, async () => events.push("next"));
  expect((await pending).isError).toBeTrue();
  expect(active?.aborted).toBeTrue();
  await next;
  resume.resolve();
  await Bun.sleep(0);
  expect(events).toEqual(["mouseMoved", "next"]);
});

test("interrupted work retains its thread permit through asynchronous cancellation cleanup", async () => {
  await using browser = await fixture((emit) => chromium(emit));
  const stop = new AbortController();
  const entered = Promise.withResolvers<void>();
  const cleaning = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const events: string[] = [];
  const action = browser.agent
    .step({ ...context, signal: stop.signal }, "one", { act: true }, async (_, signal) => {
      entered.resolve();
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
      cleaning.resolve();
      await release.promise;
      events.push("cleaned");
    })
    .catch((error) => error.message);
  await entered.promise;
  const next = browser.agent.step(context, "two", { act: true }, async () => events.push("next"));
  stop.abort();
  await cleaning.promise;
  await Bun.sleep(0);
  expect(events).toBeEmpty();
  release.resolve();
  expect(await action).toContain("stopped");
  await next;
  expect(events).toEqual(["cleaned", "next"]);
});

test("stopping browser_open during launch never navigates the canceled URL", async () => {
  const launched = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const urls: unknown[] = [];
  let targets = 0;
  await using browser = await fixture((emit) => {
    const fake = chromium(emit);
    return {
      ...fake,
      async send(method, params, session) {
        if (method === "Browser.getVersion") {
          launched.resolve();
          await release.promise;
        }
        if (method === "Target.createTarget") targets++;
        if (method === "Page.navigate") urls.push(params?.url);
        return fake.send(method, params, session);
      },
    };
  });
  const stop = new AbortController();
  const open = browserTools(browser).find((tool) => tool.name === "browser_open")!;
  const pending = open.call({ ...context, signal: stop.signal }, { url: "https://canceled.invalid" });
  await launched.promise;
  stop.abort();
  expect((await pending).isError).toBeTrue();
  expect(browser.agent.tabs(context.thread).tabs).toBeEmpty();
  release.resolve();
  await browser.agent.open(context.thread, "https://next.invalid", undefined);
  expect(urls).toEqual(["https://next.invalid/"]);
  expect(targets).toBe(1);
});

test("an unanswered version query times out, releases its process and allows a fresh launch", async () => {
  const events: string[] = [];
  await using browser = await fixture((emit) => {
    const first = events.length === 0;
    events.push("start");
    return chromium(emit, {
      ...(first && { send: async () => new Promise(() => {}) }),
      close: async () => {
        events.push("close");
      },
    });
  }, 50);
  await expect(browser.agent.open("one", "https://one.invalid", undefined)).rejects.toThrow(
    "during startup",
  );
  await browser.agent.open("two", "https://two.invalid", undefined);
  expect(events).toEqual(["start", "close", "start"]);
});

test("a failed SQLite save still closes signing-in and authenticated sockets, Chromium and downloads", async () => {
  const events: string[] = [];
  await using browser = await fixture((emit) =>
    chromium(emit, {
      close: async () => {
        events.push("process");
      },
    }),
  );
  const socket = (name: string) =>
    ({
      data: {},
      readyState: 1,
      send() {},
      close() {
        events.push(name);
      },
    }) as unknown as BrowserSocket;
  const signedIn = socket("signed in");
  browser.websocket.open!(signedIn);
  browser.websocket.message!(signedIn, JSON.stringify({ type: "open", token: "secret", scale: 1 }));
  browser.websocket.open!(socket("pending"));
  await browser.agent.open("thread", "https://one.invalid", undefined);
  const download = Bun.file(join(browser.downloads, "partial"));
  await Bun.write(download, "pending");
  browser.db.run("DROP TABLE browserTabs");
  await expect(browser.close()).rejects.toThrow("browserTabs");
  expect(events).toEqual(["pending", "signed in", "process"]);
  expect(await download.exists()).toBeFalse();
});
