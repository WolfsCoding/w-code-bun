import { expect, test } from "bun:test";
import { automaticLayout } from "./changes-layout";

test("isolated widths and a new comparison use the inclusive 900px breakpoint", () => {
  expect(automaticLayout(undefined, 900)).toBe("narrow");
  expect(automaticLayout("narrow", 901)).toBe("wide");
  expect(automaticLayout(undefined, 901)).toBe("wide");
});

test("a gesture started narrow keeps the wide preview inline until reset", () => {
  expect(automaticLayout("narrow", 901, 900)).toBe("temporary");
  expect(automaticLayout("wide", 1200, 860)).toBe("temporary");
  expect(automaticLayout("temporary", 1210)).toBe("temporary");
  expect(automaticLayout("temporary", 1000, 1210)).toBe("temporary");
  expect(automaticLayout("temporary", 900, 1210)).toBe("narrow");
  expect(automaticLayout("narrow", 901, 1210)).toBe("wide");
});
