import { expect, test } from "bun:test";
import type { Project, State } from "@w-code/contracts";
import { stateSync } from "@w-code/server/threads/sync";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as ManagedRuntime from "effect/ManagedRuntime";
import { stateWriter } from "./persist";
import { rebase } from "./rebase";
import { createThread } from "./state";
import { transportLayer } from "./transport";

const project: Project = { id: "p", name: "Project", root: "/project" };
const thread = (title: string) => ({ ...createThread("codex", { project: project.id }), title });

function setup() {
  const a = thread("Original");
  const b = thread("To delete");
  const c = thread("Removed locally");
  let saved: State = {
    threads: [a, b, c],
    current: b.id,
    theme: "midnight",
    installed: [],
    fontSize: 13,
    wordWrap: false,
  };
  const sync = stateSync(
    {
      read: () => saved,
      write: (state) => {
        saved = state;
      },
      list: () => [project],
      open: () => [project],
      threads: () => saved.threads,
      reset() {},
    },
    () => [],
  );
  sync.join("web");
  sync.join("other");
  let local = structuredClone(saved);
  const writer = stateWriter({ state: local }, (update) => {
    local = update(local);
  });
  const requests: string[] = [];
  const replies = {
    sync: async (response: Response) => response,
    init: async (response: Response) => response,
  };
  const runtime = ManagedRuntime.make(
    transportLayer({
      page: "web",
      token: "session",
      open() {
        throw Error("Unexpected socket");
      },
      signedOut() {
        throw Error("Unexpected sign out");
      },
      reload() {
        requests.push("reload");
      },
      async fetch(url, options) {
        const page = new Headers(options.headers).get("x-w-code-page")!;
        requests.push(page + url);
        if (url === "/api/sync") return replies.sync(Response.json(sync.changes(page)));
        if (url === "/api/init") {
          sync.join(page);
          return replies.init(Response.json({ state: saved, projects: [project] }));
        }
        if (url !== "/api/persist") throw Error(url);
        const [state, projects, partial, removed] = JSON.parse(String(options.body));
        sync.write(page, state, projects, partial, removed);
        return Response.json(true);
      },
    }),
  );
  const added = { ...thread("Remote"), draft: "private" };
  sync.write(
    "other",
    {
      ...saved,
      fontSize: 18,
      threads: [{ ...a, title: "Renamed", draft: "another draft" }, c, added],
    },
    [project.id],
  );
  const created = thread("Local");
  return {
    requests,
    replies,
    runtime,
    writer,
    created,
    a,
    b,
    added,
    saved: () => saved,
    local: () => local,
    edit() {
      const [first, second] = local.threads;
      local = {
        ...local,
        wordWrap: true,
        threads: [{ ...first, pinned: true }, { ...second, pinned: true }, created],
      };
    },
    save: () => runtime.runPromise(writer.save(() => local, [project])),
    close: async () => {
      sync.close();
      await runtime.dispose();
    },
  };
}

test("losing a delivered sync rebases a queued pin and deletions before the page saves", async () => {
  const page = setup();
  const delivered = Promise.withResolvers<Response>();
  const drop = Promise.withResolvers<Response>();
  page.replies.sync = (response) => {
    delivered.resolve(response);
    return drop.promise;
  };
  try {
    const reading = page.runtime.runPromise(page.writer.refresh);
    expect(await (await delivered.promise).json()).toMatchObject({
      removed: [page.b.id],
      patches: [{ id: page.a.id, fields: { title: "Renamed" } }],
    });
    page.edit();
    const writing = page.save();
    expect(page.requests).toEqual(["web/api/sync"]);
    drop.reject(Error("lost after delivery"));
    await Promise.all([reading, writing]);
    for (const state of [page.local(), page.saved()]) {
      expect(state).toMatchObject({ fontSize: 18, wordWrap: true, current: null });
      expect(state.threads.map(({ id }) => id).sort()).toEqual(
        [page.a.id, page.added.id, page.created.id].sort(),
      );
      expect(state.threads.find(({ id }) => id === page.a.id)).toMatchObject({
        pinned: true,
        title: "Renamed",
      });
    }
    expect(page.local().threads.find(({ id }) => id === page.added.id)?.draft).toBe("");
    expect(page.saved().threads.find(({ id }) => id === page.added.id)?.draft).toBe("private");
    expect(page.saved().threads.find(({ id }) => id === page.a.id)?.draft).toBe("another draft");
    await page.save();
    expect(page.requests).toEqual([
      "web/api/sync",
      "web/api/init",
      "web/api/persist",
      "web/api/persist",
    ]);
  } finally {
    await page.close();
  }
});

test("a reload merges edits by turn and keeps a local draft without replaying a rewind", () => {
  const turn = (id: string) => ({ role: "user" as const, turnId: id, text: id });
  const original = { ...thread("Before"), messages: [turn("one"), turn("rewound")] };
  const base: State = {
    threads: [original],
    current: original.id,
    theme: "midnight",
    installed: [],
    fontSize: 13,
    wordWrap: false,
  };
  const { update } = rebase(base, {
    ...base,
    threads: [{ ...original, title: "Remote", messages: [turn("one"), turn("other")] }],
  });
  const next = update({
    ...base,
    threads: [{ ...original, draft: "typing", messages: [...original.messages, turn("mine")] }],
  });
  expect(next.threads[0]).toMatchObject({
    title: "Remote",
    draft: "typing",
    messages: [turn("one"), turn("other"), turn("mine")],
  });
});

test("a failed reload blocks stale saves and waits for a new request before retrying", async () => {
  const page = setup();
  page.replies.sync = async () => new Response("{");
  page.replies.init = async () => new Response("unavailable", { status: 500 });
  try {
    await expect(page.runtime.runPromise(page.writer.refresh)).rejects.toThrow("unavailable");
    page.edit();
    await expect(page.save()).rejects.toThrow("unavailable");
    expect(page.requests).toEqual(["web/api/sync", "web/api/init", "web/api/init"]);
    page.replies.init = async (response) => response;
    await page.save();
    expect(page.saved().threads.find(({ id }) => id === page.a.id)).toMatchObject({
      title: "Renamed",
      pinned: true,
    });
    expect(page.requests.slice(3)).toEqual(["web/api/init", "web/api/persist", "web/api/persist"]);
  } finally {
    await page.close();
  }
});

test("a forgotten page cannot rejoin from a queued save while the browser reloads", async () => {
  const page = setup();
  page.replies.sync = async () => new Response("Forgotten", { status: 409 });
  try {
    await expect(page.runtime.runPromise(page.writer.refresh)).rejects.toThrow("Forgotten");
    await expect(page.save()).rejects.toThrow("Forgotten");
    expect(page.requests).toEqual(["web/api/sync", "reload"]);
  } finally {
    await page.close();
  }
});

test("interrupting a sync after dispatch also requires a reload", async () => {
  const page = setup();
  const delivered = Promise.withResolvers<void>();
  page.replies.sync = async () => {
    delivered.resolve();
    return new Promise<Response>(() => {});
  };
  try {
    const fiber = page.runtime.runFork(page.writer.refresh);
    await delivered.promise;
    await Effect.runPromise(Fiber.interrupt(fiber));
    page.edit();
    await page.save();
    expect(page.requests.slice(0, 3)).toEqual(["web/api/sync", "web/api/init", "web/api/persist"]);
    expect(page.saved().threads.find(({ id }) => id === page.a.id)).toMatchObject({
      title: "Renamed",
      pinned: true,
    });
  } finally {
    await page.close();
  }
});

test("repeated lost pulls do not turn identical reloads into more saves", async () => {
  const page = setup();
  page.replies.sync = async () => new Response("{");
  try {
    await page.runtime.runPromise(page.writer.refresh);
    await page.save();
    page.requests.length = 0;
    await page.runtime.runPromise(page.writer.refresh);
    await page.save();
    expect(page.requests).toEqual(["web/api/sync", "web/api/init"]);
  } finally {
    await page.close();
  }
});

test("a successful pull also applies before a queued save takes its snapshot", async () => {
  const page = setup();
  const delivered = Promise.withResolvers<Response>();
  const release = Promise.withResolvers<Response>();
  page.replies.sync = (response) => {
    delivered.resolve(response);
    return release.promise;
  };
  try {
    const reading = page.runtime.runPromise(page.writer.refresh);
    const response = await delivered.promise;
    page.edit();
    const writing = page.save();
    release.resolve(response);
    await Promise.all([reading, writing]);
    expect(page.saved().threads.find(({ id }) => id === page.a.id)).toMatchObject({
      title: "Renamed",
      pinned: true,
    });
    expect(page.saved().threads.some(({ id }) => id === page.b.id)).toBeFalse();
    expect(page.requests).not.toContain("web/api/init");
  } finally {
    await page.close();
  }
});
