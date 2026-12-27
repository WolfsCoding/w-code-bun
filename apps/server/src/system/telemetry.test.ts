import { expect, test } from "bun:test";
import { telemetry } from "./telemetry";
import type { Preferences } from "@w-code/preferences";

const turn: Parameters<ReturnType<typeof telemetry>["turn"]>[0] = {
  provider: "codex",
  outcome: "failed",
  seconds: 4.1,
  problem: { name: "Error", at: ["private source"] },
};

test("telemetry tiers limit the data collected and never include a stack", () => {
  let tier: Preferences["telemetryTier"] = "off";
  const sent: unknown[] = [];
  const metrics = telemetry(
    () => tier,
    { WCB_TELEMETRY_URL: "https://example.test/events" },
    async (_, options) => {
      sent.push(JSON.parse(String(options.body)));
      return new Response();
    },
  );
  const record = () => metrics.turn(turn, "custom-model");
  record();
  expect(metrics.summary().providers).toEqual({});
  tier = "minimal";
  record();
  metrics.error("page", "Error");
  expect(sent).toEqual([{ event: "turn", provider: "codex" }]);
  tier = "full";
  record();
  expect(sent[1]).toEqual({
    event: "turn",
    provider: "codex",
    outcome: "failed",
    seconds: 4,
    model: "custom-model",
    error: "Error",
  });
  expect(metrics.summary()).toEqual({ providers: { codex: 2 }, errors: 1, seconds: 4, failed: 0 });
  metrics.reset();
  expect(metrics.summary()).toEqual({ providers: {}, errors: 0, seconds: 0, failed: 0 });
});

test("without an HTTPS collector counts stay local, and DO_NOT_TRACK also disables counting", () => {
  for (const env of [
    {},
    { WCB_TELEMETRY_URL: "http://example.test" },
    { WCB_TELEMETRY_URL: "https://example.test", DO_NOT_TRACK: "1" },
  ]) {
    let sent = false;
    const metrics = telemetry(
      () => "full",
      env,
      async () => {
        sent = true;
        return new Response();
      },
    );
    metrics.error("page", "Error");
    expect(metrics.summary().errors).toBe(env.DO_NOT_TRACK ? 0 : 1);
    expect(sent).toBeFalse();
  }
});
