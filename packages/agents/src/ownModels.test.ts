import { expect, test } from "bun:test";
import type { Model } from "./catalog";
import { firstModel, inOrder, withOwnModels } from "./ownModels";

const opus: Model = {
  id: "claude-opus-5-6",
  name: "Opus 5.6",
  efforts: [{ id: "max" }],
  ultracode: true,
};
const old: Model = { id: "claude-opus-4-6", name: "Opus 4.6", efforts: [{ id: "low" }], legacy: true };
const claude = { provider: "claude" } as const;
const work = { provider: "claude", account: "work" } as const;

test("a custom model joins the account it was added to, with the options of the model it is like", () => {
  const customModels = [
    { key: "claude:next", name: "Next", like: opus.id },
    { key: "claude:older", name: "Older", like: old.id },
    { key: "claude:plain", name: "Plain", like: "gone" },
    { key: "claude@work:gateway", name: "Gateway" },
    // The CLI reports this one, by the ID of its other window.
    { key: "claude:claude-opus-4-6[1m]", name: "Mine" },
  ];
  const own = { customModels, hiddenModels: [] };
  expect(withOwnModels([opus, old], claude, own)).toEqual([
    opus,
    old,
    { id: "next", name: "Next", efforts: [{ id: "max" }], ultracode: true, custom: true },
    { id: "older", name: "Older", efforts: [{ id: "low" }], custom: true },
    { id: "plain", name: "Plain", custom: true },
  ]);
  expect(withOwnModels([], work, own)).toEqual([{ id: "gateway", name: "Gateway", custom: true }]);
});

test("a hidden model stays known, and a thread without a model does not start on it", () => {
  const own = { customModels: [], hiddenModels: ["claude:" + opus.id] };
  const models = withOwnModels([opus, old], claude, own);
  expect(models).toEqual([{ ...opus, hidden: true }, old]);
  expect(firstModel(models)).toBe(old);
  expect(withOwnModels([opus], work, own)).toEqual([opus]);
  expect(firstModel([{ ...opus, hidden: true }])?.id).toBe(opus.id);
  expect(firstModel([{ id: "next", name: "Next", custom: true }])).toBeUndefined();
});

test("moved models come first, for the account they were moved in", () => {
  const next: Model = { id: "next", name: "Next" };
  const order = ["claude:next", "claude:gone", "claude:" + old.id];
  expect(inOrder([opus, old, next], claude, order)).toEqual([next, old, opus]);
  expect(inOrder([opus, old, next], work, order)).toEqual([opus, old, next]);
});
