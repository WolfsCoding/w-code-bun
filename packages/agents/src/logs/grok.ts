import type { LineReader } from "../sessionLogs";
import { count, record, splitUsage, text } from "./values";

type Counts = Record<string, unknown>;
// Grok counts cached tokens inside inputTokens and reasoning inside outputTokens.
function grokUsage(raw: Counts) {
  const cachedInput = count(raw.cachedReadTokens);
  const cacheWrite = count(raw.cacheCreationTokens);
  return splitUsage({
    fresh: Math.max(0, count(raw.inputTokens) - cachedInput - cacheWrite),
    cachedInput,
    cacheWrite,
    output: count(raw.outputTokens),
    reasoning: count(raw.reasoningTokens),
  });
}

/** Follows parseGrokLine in T3 Code's grokTranscriptUsage.ts. A turn is one line, split by model. */
export const grok: LineReader = {
  files: "**/updates.jsonl",
  markers: ['"turn_completed"'],
  line(value) {
    const line = record(value);
    const params = record(line.params);
    const update = record(params.update);
    if (update.sessionUpdate !== "turn_completed") return [];
    const seconds = count(line.timestamp);
    const time =
      count(record(params._meta).agentTimestampMs) || (seconds > 1e12 ? seconds : seconds * 1000);
    if (!time) return [];
    const session = text(params.sessionId);
    const whole = record(update.usage);
    const byModel = Object.entries(record(whole.modelUsage)).flatMap(([model, raw]) => {
      const usage = grokUsage(record(raw));
      return model && usage ? [{ model, usage }] : [];
    });
    const total = byModel.length ? undefined : grokUsage(whole);
    // Prompt IDs start over with each process, so the time is part of the key.
    return (total ? [{ model: "grok", usage: total }] : byModel).map(({ model, usage }) => ({
      key: ["grok", session, text(update.prompt_id), time, model].join(":"),
      session,
      folder: "",
      model,
      time,
      usage,
    }));
  },
};
