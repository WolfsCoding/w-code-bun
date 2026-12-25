/** The tokens of one turn. `input` and `output` are everything the provider processed. */
export type TokenUsage = {
  input: number;
  output: number;
  /** The part of `input` read from the provider's cache. */
  cachedInput?: number;
  /** The part of `input` written to the provider's cache. */
  cacheWrite?: number;
  /** The part of `output` spent on reasoning, where the provider says. */
  reasoning?: number;
  /** The model the provider reports having run. */
  model?: string;
};

type Counts = Record<string, unknown> | undefined;
const count = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;

function usage(input: number, output: number, parts: Omit<TokenUsage, "input" | "output">) {
  const result: TokenUsage = { input, output };
  if (parts.cachedInput) result.cachedInput = parts.cachedInput;
  if (parts.cacheWrite) result.cacheWrite = parts.cacheWrite;
  if (parts.reasoning) result.reasoning = parts.reasoning;
  if (parts.model) result.model = parts.model;
  return result;
}

export function addUsage(a: TokenUsage, b: TokenUsage) {
  return usage(a.input + b.input, a.output + b.output, {
    cachedInput: (a.cachedInput ?? 0) + (b.cachedInput ?? 0),
    cacheWrite: (a.cacheWrite ?? 0) + (b.cacheWrite ?? 0),
    reasoning: (a.reasoning ?? 0) + (b.reasoning ?? 0),
    model: b.model ?? a.model,
  });
}

// Codex counts cached tokens inside input_tokens and reasoning inside output_tokens.
export function codexUsage(raw: Counts): TokenUsage | undefined {
  if (typeof raw?.input_tokens !== "number" || typeof raw.output_tokens !== "number") return;
  return usage(raw.input_tokens, raw.output_tokens, {
    cachedInput: count(raw.cached_input_tokens),
    cacheWrite: count(raw.cache_write_input_tokens),
    reasoning: count(raw.reasoning_output_tokens),
  });
}

// Claude reports cache reads and writes next to input_tokens, which holds only the rest.
export function claudeUsage(raw: Counts, model?: string): TokenUsage | undefined {
  if (typeof raw?.input_tokens !== "number" || typeof raw.output_tokens !== "number") return;
  const cachedInput = count(raw.cache_read_input_tokens);
  const cacheWrite = count(raw.cache_creation_input_tokens);
  return usage(raw.input_tokens + cachedInput + cacheWrite, raw.output_tokens, {
    cachedInput,
    cacheWrite,
    model,
  });
}

/** How long Claude keeps what this request put into its cache, in milliseconds. */
export function claudeCache(raw: Counts) {
  const written = raw?.cache_creation as Counts;
  if (count(written?.ephemeral_1h_input_tokens)) return 60 * 60_000;
  if (count(written?.ephemeral_5m_input_tokens)) return 5 * 60_000;
}

/** What a Codex session used so far, as its app server counts it. */
export const codexTotal = (raw: Record<string, unknown>) =>
  codexUsage({
    input_tokens: raw.inputTokens,
    output_tokens: raw.outputTokens,
    cached_input_tokens: raw.cachedInputTokens,
    cache_write_input_tokens: raw.cacheWriteInputTokens,
    reasoning_output_tokens: raw.reasoningOutputTokens,
  });

/** What an ACP agent counted for one prompt. It keeps every kind of token apart. */
export function acpUsage(raw: Counts, model?: string): TokenUsage | undefined {
  if (typeof raw?.inputTokens !== "number" || typeof raw.outputTokens !== "number") return;
  const cachedInput = count(raw.cachedReadTokens);
  const cacheWrite = count(raw.cachedWriteTokens);
  const reasoning = count(raw.thoughtTokens);
  return usage(raw.inputTokens + cachedInput + cacheWrite, raw.outputTokens + reasoning, {
    cachedInput,
    cacheWrite,
    reasoning,
    model,
  });
}
