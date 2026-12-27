import { expect, test } from "bun:test";
import { relayRequest, webhookQueue, type RelayWebhook } from "./webhookQueue";

test("offline webhook delivery requires the same inbox, skips expired requests and waits for acknowledgements", async () => {
  let time = 0;
  const delivered: RelayWebhook[] = [];
  const host = "a".repeat(43);
  const inbox = "b".repeat(43);
  const url = "https://relay.example/inbox/" + host + "/" + inbox + "/hooks/task/" + "c".repeat(43);
  const queue = webhookQueue(
    (id, message) => {
      expect(id).toBe(host);
      delivered.push(JSON.parse(message).webhook);
      return true;
    },
    () => time,
  );
  const post = (body: string) =>
    queue.receive(
      new Request(url, {
        method: "POST",
        body,
        headers: { authorization: "private", cookie: "private", "x-event": "build" },
      }),
    );
  expect((await post("before opt-in")).status).toBe(404);
  queue.configure(host, inbox);
  queue.offline(host);
  expect((await post("old")).status).toBe(202);
  time += 60_000;
  await post("first");
  await post("second");
  time = 86_400_000;
  queue.prune();
  expect(delivered).toHaveLength(0);
  queue.configure(host, inbox);
  expect(delivered).toHaveLength(1);
  const request = relayRequest(delivered[0]);
  expect(await request.text()).toBe("first");
  expect(request.headers.get("x-event")).toBe("build");
  expect(request.headers.has("authorization")).toBeFalse();
  expect(request.headers.has("cookie")).toBeFalse();
  queue.acknowledge(host, "unknown");
  expect(delivered).toHaveLength(1);
  queue.acknowledge(host, delivered[0].id);
  expect(await relayRequest(delivered[1]).text()).toBe("second");
  queue.offline(host);
  queue.configure(host, "d".repeat(43));
  expect(delivered).toHaveLength(2);
  expect((await post("wrong inbox")).status).toBe(404);
});
