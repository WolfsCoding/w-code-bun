import { expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import { languageClient, WorkerFailure } from "./worker";

class TestWorker extends EventTarget {
  terminated = false;
  sent: number[] = [];
  onerror?: () => void;
  postMessage({ id }: { id: number }) {
    this.sent.push(id);
  }
  answer(id: number, result: string) {
    this.dispatchEvent(new MessageEvent("message", { data: { id, result } }));
  }
  terminate() {
    this.terminated = true;
  }
}
const request = (id: number) => ({ id });

test("cancelling one web language call leaves its sibling and shared worker live", async () => {
  const worker = new TestWorker();
  const client = languageClient(Effect.succeed(worker as unknown as Worker));
  const stop = new AbortController();
  const first = client.ask(request, stop.signal);
  const second = client.ask(request, new AbortController().signal);
  await Bun.sleep(0);
  expect(worker.sent).toEqual([1, 2]);
  stop.abort();
  expect(await first).toBeUndefined();
  worker.answer(1, "stale");
  worker.answer(2, "fresh");
  expect(await second).toBe("fresh");
  expect(worker.terminated).toBe(false);
  client.stop();
  await Bun.sleep(0);
  expect(worker.terminated).toBe(true);
});

test("cancelled compiler requests skip their delta and worker failures release queued calls", async () => {
  const worker = new TestWorker();
  const client = languageClient(Effect.succeed(worker as unknown as Worker), { serial: true });
  const stop = new AbortController();
  const live = new AbortController().signal;
  const first = client.ask(request, live);
  const skipped = client.ask(request, stop.signal);
  const last = client.ask(request, live);
  stop.abort();
  await Bun.sleep(0);
  expect(worker.sent).toEqual([1]);
  worker.answer(1, "first");
  expect(await first).toBe("first");
  expect(await skipped).toBeUndefined();
  await Bun.sleep(0);
  expect(worker.sent).toEqual([1, 2]);
  const queued = client.ask(request, live);
  worker.onerror!();
  expect(await last).toBeUndefined();
  expect(await queued).toBeUndefined();
  expect(worker.sent).toEqual([1, 2]);
  expect(worker.terminated).toBe(true);
});

test("an unavailable asset and a timed-out worker can both be retried", async () => {
  const workers: TestWorker[] = [];
  let loads = 0;
  const client = languageClient(
    Effect.suspend(() => {
      if (++loads === 1) return Effect.fail(new WorkerFailure());
      const worker = new TestWorker();
      workers.push(worker);
      return Effect.succeed(worker as unknown as Worker);
    }),
    { timeout: 25 },
  );
  const signal = new AbortController().signal;
  expect(await client.ask(request, signal)).toBeUndefined();
  expect(await client.ask(request, signal)).toBeUndefined();
  expect(workers[0].terminated).toBe(true);
  const next = client.ask(request, signal);
  await Bun.sleep(0);
  workers[1].answer(workers[1].sent[0], "ok");
  expect(await next).toBe("ok");
  client.stop();
});
