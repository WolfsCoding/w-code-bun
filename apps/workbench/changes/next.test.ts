import { expect, test } from "bun:test";
import { featureBranch, heldBack, nextAction } from "./next";

const file = (path: string, status = "M") => ({ path, status });
const clean = { revision: "r", head: "h", ahead: 0, behind: 0, staged: [], unstaged: [] };
const changed = { ...clean, unstaged: [file("a")] };
const tracked = { upstream: "origin/work" };
const forge = { origin: true, main: "main", beyond: 1, pulls: true };
const label = (
  checkout: Partial<Parameters<typeof nextAction>[0]["checkout"]>,
  state: Partial<typeof forge> = {},
  { branch = "work", pull = false } = {},
) => {
  const next = nextAction({ branch, checkout: { ...clean, ...checkout } }, { ...forge, ...state }, pull);
  return "hint" in next ? next.label + " (off)" : next.label;
};

test("changes go as far as the repository allows", () => {
  expect(label(changed)).toBe("Commit, Push & PR");
  expect(label(changed, {}, { pull: true })).toBe("Commit & Push");
  expect(label(changed, {}, { branch: "main" })).toBe("Commit & Push");
  expect(label(changed, { pulls: false })).toBe("Commit & Push");
  expect(label(changed, { main: undefined })).toBe("Commit & Push");
  expect(label(changed, { origin: false })).toBe("Commit");
  expect(label(changed, {}, { branch: "(detached)" })).toBe("Commit");
  // A push would be refused until the branch is updated.
  expect(label({ ...changed, ...tracked, behind: 1 })).toBe("Commit");
});

test("without changes the button offers what is left to do", () => {
  expect(label({}, { origin: false })).toBe("Publish Repository");
  expect(label({ head: "" }, { origin: false })).toBe("Commit (off)");
  expect(label({})).toBe("Push & Create PR");
  expect(label({}, { beyond: 0 })).toBe("Commit (off)");
  expect(label({}, {}, { branch: "main" })).toBe("Push");
  expect(label({ ...tracked, ahead: 1 })).toBe("Push & Create PR");
  expect(label({ ...tracked, ahead: 1 }, {}, { pull: true })).toBe("Push");
  expect(label(tracked)).toBe("Create PR");
  expect(label(tracked, {}, { pull: true })).toBe("Commit (off)");
  expect(label({ ...tracked, behind: 2 })).toBe("Pull");
  expect(label({ ...tracked, behind: 2, ahead: 1 })).toBe("Push (off)");
});

test("new files that may hold secrets wait for someone to check them", () => {
  const unstaged = [file(".env", "?"), file("config/.env"), file("a", "?")];
  expect(heldBack({ ...clean, unstaged })).toEqual([".env"]);
});

test("a branch is named after the commit and never takes a name that is in use", () => {
  expect(featureBranch("Trim the user's query (#12).", [])).toBe("feature/trim-the-users-query-12");
  expect(featureBranch("Größe prüfen", [])).toBe("feature/gro-e-prufen");
  expect(featureBranch("检索", [])).toBe("feature/update");
  expect(featureBranch("Trim", ["Feature/trim", "feature/trim-2/deep"])).toBe("feature/trim-3");
  expect(featureBranch("Trim", ["feature"])).toBe("feature-2/trim");
  expect(featureBranch("a".repeat(63) + " b", [])).toBe("feature/" + "a".repeat(63));
});
