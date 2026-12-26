import type { ModelPrice } from "@w-code/contracts";

const SOURCE =
  "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";
const DAY = 24 * 3600000;

type Table = Record<string, Record<string, unknown> | undefined>;

/** The list price of a model. One without an input and an output price has none. */
export function priceOf(table: Table, model: string): ModelPrice | undefined {
  // Claude names its long context variants "model[1m]".
  const key = model.trim().toLowerCase().split("[")[0];
  const find = (name: unknown) =>
    typeof name === "string" && Object.hasOwn(table, name) ? table[name] : undefined;
  const named = find(key);
  // "claude-opus-latest" and its like only name the model they stand for.
  const entry = find(named?.alias_of) ?? named;
  const price = (name: string) => {
    const value = entry?.[name];
    return typeof value === "number" && Number.isFinite(value) ? value : undefined;
  };
  const input = price("input_cost_per_token");
  const output = price("output_cost_per_token");
  if (input === undefined || output === undefined) return;
  return {
    input,
    output,
    cacheRead: price("cache_read_input_token_cost") ?? input,
    cacheWrite: price("cache_creation_input_token_cost") ?? input,
  };
}

/** Prices from LiteLLM's public table, read at most once a day. The models stay on this machine. */
export function modelPrices(
  load = async (signal: AbortSignal): Promise<Table> => {
    const response = await fetch(SOURCE, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
    });
    if (!response.ok) throw Error("Prices answered " + response.status);
    return response.json();
  },
) {
  let held: { at: number; table: Promise<Table> } | undefined;
  return async (models: string[], signal: AbortSignal) => {
    if (!held || Date.now() - held.at > DAY) {
      const read = { at: Date.now(), table: load(signal) };
      held = read;
      read.table.catch(() => {
        if (held === read) held = undefined;
      });
    }
    const table = await held.table;
    return Object.fromEntries(
      models.flatMap((model) => {
        const price = priceOf(table, model);
        return price ? [[model, price]] : [];
      }),
    );
  };
}
