import { expect, test } from "bun:test";
import { modelPattern } from "./index";
import { countedAs, maxOwnPrices, ownPriceOf, parsePrice, validOwnPrices } from "./prices";

test("an own price is per million tokens, and a missing cache price is the input price", () => {
  const prices = {
    opus: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 0 },
    "opus[1m]": { input: 10, output: 40 },
  };
  expect(ownPriceOf(prices, "opus")).toEqual({
    input: 5e-6,
    output: 25e-6,
    cacheRead: 0.5e-6,
    cacheWrite: 0,
  });
  expect(ownPriceOf(prices, "opus[1m]")).toMatchObject({ input: 10e-6, cacheRead: 10e-6 });
  expect(ownPriceOf({ opus: prices.opus }, "opus[1m]")).toMatchObject({ input: 5e-6 });
  for (const model of ["", "sonnet", "constructor"]) expect(ownPriceOf(prices, model)).toBeUndefined();
});

test("a mapped model counts as the last model of its mappings", () => {
  const prices = {
    preview: { as: "opus-next" },
    "opus-next": { as: "opus" },
    opus: { input: 5, output: 25 },
    old: { as: "older" },
    older: { as: "old" },
    long: { as: "long[1m]" },
  };
  expect(
    ["preview", "preview[1m]", "opus", "opus[1m]", "other"].map((id) => countedAs(prices, id)),
  ).toEqual(["opus", "opus", "opus", "opus[1m]", "other"]);
  expect(["old", "older"].map((id) => countedAs(prices, id))).toEqual(["old", "older"]);
  expect(["long", "long[1m]"].map((id) => countedAs(prices, id))).toEqual(["long[1m]", "long[1m]"]);
  expect(ownPriceOf(prices, "preview")).toBeUndefined();
});

test("typed prices take a comma or a point and nothing else", () => {
  expect(["2.5", " 2,5 ", ".5", "0", "3."].map(parsePrice)).toEqual([2.5, 2.5, 0.5, 0, 3]);
  for (const text of ["", "-1", "1e3", "$2", "1.2.3", "2000000"])
    expect(parsePrice(text)).toBeUndefined();
});

test("only complete prices of real model IDs are stored", () => {
  const ok = (value: unknown) => validOwnPrices(value, modelPattern);
  expect(ok({})).toBeTrue();
  expect(ok({ "claude-opus[1m]": { input: 1, output: 0, cacheRead: 0.1 } })).toBeTrue();
  expect(ok({ "claude-opus-preview": { as: "claude-opus" } })).toBeTrue();
  for (const bad of [
    null,
    [],
    { opus: null },
    { opus: { input: 1 } },
    { opus: { input: -1, output: 1 } },
    { opus: { input: 1, output: "1" } },
    { opus: { input: 1, output: 1, note: 1 } },
    { "a b": { input: 1, output: 1 } },
    { opus: { as: "" } },
    { opus: { as: "sonnet", input: 1 } },
    Object.fromEntries(
      Array.from({ length: maxOwnPrices + 1 }, (_, i) => ["m" + i, { input: 1, output: 1 }]),
    ),
  ])
    expect(ok(bad)).toBeFalse();
});
