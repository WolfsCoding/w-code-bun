import { expect, test } from "bun:test";
import { previewReady } from "./preview";

const { signal } = new AbortController();

test("a preview is ready once its server listens", async () => {
  const taken = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const { port } = taken;
  expect(await previewReady(`http://localhost:${port}/app`, signal)).toBeTrue();
  taken.stop(true);
  const waiting = previewReady(`http://127.0.0.1:${port}`, signal);
  const late = Bun.listen({ hostname: "127.0.0.1", port, socket: { data() {} } });
  expect(await waiting).toBeTrue();
  late.stop(true);
  expect(await previewReady(`http://127.0.0.1:${port}`, signal, 1)).toBeFalse();
  expect(await previewReady(`http://127.0.0.1:${port}`, AbortSignal.abort())).toBeFalse();
});

test("other computers are not contacted, and other addresses are refused", async () => {
  expect(await previewReady("https://preview.invalid", signal)).toBeTrue();
  for (const address of ["http://preview.invalid", "file:///C:/", 3000, undefined])
    await expect(previewReady(address, signal)).rejects.toThrow("Invalid preview address");
});
