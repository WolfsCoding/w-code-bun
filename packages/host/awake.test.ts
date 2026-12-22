import { dlopen } from "bun:ffi";
import { expect, test } from "bun:test";
import { keepAwake } from "./awake";

const continuous = 0x80000000;
const awake = 0x80000001;

test.if(process.platform === "win32")("Windows stays awake until the last hold is released", () => {
  const { symbols } = dlopen("kernel32.dll", {
    SetThreadExecutionState: { args: ["u32"], returns: "u32" },
  });
  // The call returns the state it replaces, so set the same state again to read it.
  const read = (expected: number) => symbols.SetThreadExecutionState(expected) >>> 0;
  const first = keepAwake();
  const second = keepAwake();
  expect(read(awake)).toBe(awake);
  first();
  first();
  expect(read(awake)).toBe(awake);
  second();
  expect(read(continuous)).toBe(continuous);
  keepAwake()();
  expect(read(continuous)).toBe(continuous);
});
