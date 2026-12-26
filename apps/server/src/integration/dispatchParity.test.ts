import { expect, test } from "bun:test";
import { UnknownPage } from "@w-code/contracts/sync";
import type { Device } from "@w-code/remote/types";
import { Effect, Exit, FiberSet, Scope } from "effect";
import { makeDispatch } from "../host/dispatch";
import { commandOutputs } from "../threads/commandOutput";
import type { history } from "../threads/history";
import { PersistenceError } from "../threads/persistence";

const device: Device = { id: "phone", name: "Phone", kind: "app", created: 1, seen: 1 };
const post = (args: unknown, page = "workbench") =>
  new Request("http://localhost/api/call", {
    method: "POST",
    headers: { "x-w-code-page": page },
    body: JSON.stringify(args),
  });

type Checkout = { root: string; journal: ReturnType<typeof history> };

// Stub individual collaborators, keeping the dispatcher dependencies type-checked.
const stub = <A>(members: Partial<NoInfer<A>>): A => members as A;

function dispatcher() {
  const logged: unknown[] = [];
  const stale = new UnknownPage();
  const bytes = Buffer.from([9, 0, 255, 128, 9]).subarray(1, 4);
  const scope = Scope.makeUnsafe();
  const dispatch = makeDispatch<Checkout>({
    requests: Effect.runSync(Scope.provide(FiberSet.make(), scope)),
    pending: Effect.runSync(Scope.provide(FiberSet.make(), scope)),
    outputs: commandOutputs(),
    attachments: stub({}),
    running: () => false,
    run: () => Effect.die("Unexpected turn"),
    requireOpen() {},
    log(_method: string, error: unknown) {
      logged.push(error);
    },
    methods: stub({
      sync: () => Effect.fail(new PersistenceError({ operation: "sync", cause: stale })),
      cancel: async (id: string) => id === "active",
    }),
    scoped: stub({
      attachFolder(this: { page?: string; device?: Device }, at: { root: string }, ...args: unknown[]) {
        return Effect.succeed(JSON.stringify([at.root, this.page, this.device?.id, args]));
      },
    }),
    async checkout(root: unknown) {
      if (root !== "root") throw Error("Unknown workspace");
      return { root, journal: stub({}) };
    },
    devices: stub({
      frame: async () => bytes,
      video: async () =>
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(bytes);
            controller.close();
          },
        }),
    }),
    remote: () => stub({ guestFile: () => bytes, devServers: false }),
    browser: stub({ download: () => new Response(bytes) }),
  });
  return {
    ...dispatch,
    logged,
    stale,
    [Symbol.asyncDispose]: () => Effect.runPromise(Scope.close(scope, Exit.void)),
  };
}

test("dispatch consumes only the workspace root and keeps each caller's page and device", async () => {
  await using host = dispatcher();
  const rest = [null, 0, false, ["file"], { extra: "kept" }];
  const args = ["root", ...rest];
  const local = await host.http("/api/attachFolder", post(args));
  const paired = await host.remote("attachFolder", post(args, "other"), device);
  const socket = await host.socket("attachFolder", ["root"], {});
  expect(JSON.parse(await local.json())).toEqual(["root", "workbench", null, rest]);
  expect(JSON.parse(await paired.json())).toEqual(["root", "other", device.id, rest]);
  expect(JSON.parse(await socket.json())).toEqual(["root", null, null, []]);
  expect(await (await host.socket("cancel", ["active"], {})).json()).toBeTrue();
  const missing = await host.socket("attachFolder", [], {});
  expect(missing.status).toBe(400);
  expect(await missing.text()).toBe("Unknown workspace");
});

test("dispatch preserves stale-page errors for the gateway and maps them to 409 locally", async () => {
  await using host = dispatcher();
  const local = await host.http("/api/sync", post([]));
  expect(local.status).toBe(409);
  expect(await local.text()).toBe(host.stale.message);
  await expect(host.remote("sync", post([]), device)).rejects.toBe(host.stale);
  expect(host.logged).toEqual([]);
});

test("binary responses preserve byte ranges, content types and the caller's permissions", async () => {
  await using host = dispatcher();
  for (const method of ["deviceFrame", "deviceVideo", "guestFile"]) {
    const response = await host.socket(method, ["id"], {});
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-type")).toBe(
      method === "deviceFrame" ? "image/png" : "application/octet-stream",
    );
    expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([0, 255, 128]);
  }
  for (const method of ["guestFile", "browserDownload"])
    await expect(host.remote(method, post(["id"]), device)).rejects.toThrow("Unknown method");
});
