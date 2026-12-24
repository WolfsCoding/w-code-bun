import type { TokenUsage } from "../usage";

export const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
export const list = (value: unknown) => (Array.isArray(value) ? value.map(record) : []);
export const text = (value: unknown) => (typeof value === "string" ? value : "");
export const count = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;

/** Usage from an agent that keeps every kind of input token apart. Undefined when it used none. */
export function splitUsage(tokens: {
  fresh: number;
  cachedInput: number;
  cacheWrite: number;
  output: number;
  reasoning: number;
}): TokenUsage | undefined {
  const { fresh, cachedInput, cacheWrite, output, reasoning } = tokens;
  const input = fresh + cachedInput + cacheWrite;
  if (!(input + output)) return;
  return { input, output, cachedInput, cacheWrite, reasoning: Math.min(reasoning, output) };
}
