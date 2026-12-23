/** US dollars per million tokens. Without a cache price the input price counts. */
export type OwnPrice = { input: number; output: number; cacheRead?: number; cacheWrite?: number };
/** Prices the user set, by the model's ID. */
export type OwnPrices = Record<string, OwnPrice>;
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
      amount(price.input) &&
      amount(price.output) &&
      Object.keys(price).every(
        (part) => (parts as readonly string[]).includes(part) && amount(price[part]),
      ),
  );

/** What the user set for a model, in US dollars per token. A long context variant falls back to its model. */
export function ownPriceOf(prices: OwnPrices, model: string) {
  const id = [model, model.split("[")[0]].find((id) => Object.hasOwn(prices, id));
  if (id === undefined) return;
  const { input, output, cacheRead = input, cacheWrite = input } = prices[id];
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
