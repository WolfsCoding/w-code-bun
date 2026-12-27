import { expect, test } from "bun:test";
import type { RunInput } from "@w-code/agents";
import { claudeCompactions } from "./compaction";

test("Claude prepares a fork only near the limit and applies it to the same session once", async () => {
  const input: RunInput = {
    thread: "test",
    sessionId: "session",
    provider: "claude",
    model: "model",
    cwd: "dir",
    access: "approval-required",
    signal: new AbortController().signal,
    prompt: "Next",
    backgroundCompactionEnabled: true,
  };
  const calls: RunInput[] = [];
  const prep = claudeCompactions(async (job, send) => {
    calls.push(job);
    send({ type: "session", value: "fork" });
    send({ type: "tool", value: { id: "compact", name: "Compact context", status: "completed" } });
  });
  async function prepare(used: number) {
    const turn = prep.turn({ ...input });
    turn.observe({ type: "session", value: "session" });
    turn.observe({ type: "cursor", value: "cut" });
    turn.observe({ type: "context", value: { window: 200000, used } });
    turn.prepare({ command: ["claude"] });
    await Promise.resolve();
  }
  await prepare(9000);
  expect(calls).toHaveLength(0);
  await prepare(160000);
  expect(calls[0]).toMatchObject({ prompt: "/compact", forkSession: true, resumeSessionAt: "cut" });
  expect(prep.turn({ ...input, sessionId: "other" }).applied).toBeFalse();
  await prepare(160000);
  const next = { ...input };
  expect(prep.turn(next).applied).toBeTrue();
  expect(next.sessionId).toBe("fork");
  expect(prep.turn({ ...input }).applied).toBeFalse();
  await prep.close();
});
