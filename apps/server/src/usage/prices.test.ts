import { expect, test } from "bun:test";
import { modelPrices, priceOf } from "./prices";

const table = {
  opus: {
    input_cost_per_token: 5,
    output_cost_per_token: 25,
    cache_read_input_token_cost: 0.5,
    cache_creation_input_token_cost: 6,
  },
  plain: { input_cost_per_token: 1, output_cost_per_token: 2 },
  image: { input_cost_per_token: 1 },
  latest: { alias_of: "opus" },
};

test("a model's price is found by its name, and one without a full price has none", () => {
  const opus = { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6 };
  expect(priceOf(table, "opus")).toEqual(opus);
  expect(priceOf(table, "Opus[1m]")).toEqual(opus);
  expect(priceOf(table, "latest")).toEqual(opus);
  expect(priceOf(table, "plain")).toEqual({ input: 1, output: 2, cacheRead: 1, cacheWrite: 1 });
  for (const model of ["image", "unknown", "", "constructor"])
    expect(priceOf(table, model)).toBeUndefined();
});

test("the table is loaded once, and again after a failure", async () => {
  let loads = 0;
  const prices = modelPrices(async () => {
    if (++loads === 1) throw Error("offline");
    return table;
  });
  const { signal } = new AbortController();
  await expect(prices(["plain"], signal)).rejects.toThrow("offline");
  expect(Object.keys(await prices(["plain", "unknown"], signal))).toEqual(["plain"]);
  expect(Object.keys(await prices(["opus"], signal))).toEqual(["opus"]);
  expect(loads).toBe(2);
});
