/** US dollars per million tokens. Without a cache price the input price counts. */
export type OwnPrice = { input: number; output: number; cacheRead?: number; cacheWrite?: number };
/** A model whose usage counts as that of another one, at its price. */
export type Mapping = { as: string };
/** What the user set, by the model's ID. */
export type OwnPrices = Record<string, OwnPrice | Mapping>;
export const maxOwnPrices = 200;

const parts = ["input", "output", "cacheRead", "cacheWrite"] as const;
const amount = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1_000_000;

export const validOwnPrices = (value: unknown, model: RegExp) =>
  !!value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).length <= maxOwnPrices &&
  Object.entries(value).every(
    ([id, price]) =>
      model.test(id) &&
      !!price &&
      typeof price === "object" &&
      ("as" in price
        ? typeof price.as === "string" && model.test(price.as) && Object.keys(price).length === 1
        : amount(price.input) &&
          amount(price.output) &&
          Object.keys(price).every(
            (part) => (parts as readonly string[]).includes(part) && amount(price[part]),
          )),
  );

// A long context variant falls back to its model.
const rowOf = (prices: OwnPrices, model: string) =>
  [model, model.split("[")[0]].find((id) => Object.hasOwn(prices, id));

/** The model the usage of this one counts as. Mappings that lead in a circle count for nothing. */
export function countedAs(prices: OwnPrices, model: string) {
  const row = rowOf(prices, model);
  const seen = new Set<string>();
  for (let id = row; id !== undefined;) {
    const entry = Object.hasOwn(prices, id) ? prices[id] : undefined;
    if (!entry || !("as" in entry)) return id === row ? model : id;
    if (seen.has(id)) return model;
    seen.add(id);
    id = entry.as;
  }
  return model;
}

/** The price the user set for a model, in US dollars per token. */
export function ownPriceOf(prices: OwnPrices, model: string) {
  const id = rowOf(prices, model);
  const price = id === undefined ? undefined : prices[id];
  if (!price || "as" in price) return;
  const { input, output, cacheRead = input, cacheWrite = input } = price;
  return {
    input: input / 1e6,
    output: output / 1e6,
    cacheRead: cacheRead / 1e6,
    cacheWrite: cacheWrite / 1e6,
  };
}

/** Reads a typed price. Undefined when it is none. */
export function parsePrice(text: string) {
  const raw = text.trim().replace(",", ".");
  const value = /^(\d+\.?\d*|\.\d+)$/.test(raw) ? Number(raw) : undefined;
  return amount(value) ? value : undefined;
}
