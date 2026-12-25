import { expect, test } from "bun:test";
import {
  actionProblem,
  draftIcon,
  checkoutNames,
  folderName,
  iconDraft,
  iconSummary,
  matchGlyphs,
  keepOrder,
  matchImages,
  orderProjects,
  saveAction,
  tileText,
} from "./model";

test("an action needs a name, a command and a shortcut nothing else has", () => {
  const dev = { id: "a", name: "Dev", command: "bun dev", icon: "play", shortcut: "Ctrl+E" } as const;
  const check = { id: "b", name: "Check", command: "bun run check", icon: "test" } as const;
  expect(actionProblem(check, [dev], undefined)).toBeUndefined();
  expect(actionProblem({ ...check, name: " " }, [dev], undefined)).toBe("Name is required.");
  expect(actionProblem({ ...check, command: "" }, [dev], undefined)).toBe("Command is required.");
  expect(actionProblem({ ...check, shortcut: "Ctrl+E" }, [dev], undefined)).toBe(
    "Ctrl+E is already assigned to Dev.",
  );
  expect(actionProblem({ ...check, shortcut: "Ctrl+P" }, [dev], "Go to file")).toBe(
    "Ctrl+P is already assigned to Go to file.",
  );
  expect(actionProblem(dev, [dev, check], undefined)).toBeUndefined();
  expect(
    actionProblem({ ...check, previewUrl: "http://localhost:3000" }, [], undefined),
  ).toBeUndefined();
  expect(actionProblem({ ...check, previewUrl: "http://example.com" }, [], undefined)).toMatch(/HTTPS/);

  expect(saveAction([dev], check)).toEqual([dev, check]);
  expect(saveAction([dev, check], { ...dev, name: "Serve" })).toEqual([
    { ...dev, name: "Serve" },
    check,
  ]);
});

test("an action cannot take a shortcut the app or a text field handles itself", () => {
  const action = { id: "a", name: "Dev", command: "bun dev", icon: "play" } as const;
  const fixed =
    "C V X A Z Y F J 1 9 Enter ` K O U [ ] Shift+L Shift+H Shift+S Shift+~ Shift+Enter Alt+Shift+P";
  for (const keys of fixed.split(" "))
    expect(actionProblem({ ...action, shortcut: "Ctrl+" + keys }, [], undefined)).toBe(
      "Ctrl+" + keys + " is built in and cannot be assigned.",
    );
  for (const keys of ["Alt+T", "Shift+T", "R", "0", "F5"])
    expect(actionProblem({ ...action, shortcut: "Ctrl+" + keys }, [], undefined)).toBeUndefined();
  for (const shortcut of ["Enter", "Space", "ArrowDown", "Shift+Home"])
    expect(actionProblem({ ...action, shortcut }, [], undefined)).toMatch(/is built in/);
  for (const shortcut of ["Alt+T", "F5", "Shift+Escape", "K"])
    expect(actionProblem({ ...action, shortcut }, [], undefined)).toBeUndefined();
});

test("a project is named after its folder until it is given a name", () => {
  expect(folderName("C:\\code\\atlas")).toBe("atlas");
  expect(folderName("/home/me/atlas/")).toBe("atlas");
  expect(folderName("C:\\")).toBe("C:");
  expect(checkoutNames(["/a/shop", "/b/shop", "/b/shop-two"])).toEqual([
    "/a/shop",
    "/b/shop",
    "shop-two",
  ]);
  expect(tileText("atlas")).toBe("AS");
});

test("icon search needs every word", () => {
  const names = ["folder-code", "folder-open", "code", "git-branch"];
  expect(matchGlyphs(names, "")).toEqual(names);
  expect(matchGlyphs(names, "Folder code")).toEqual(["folder-code"]);
  expect(matchGlyphs(names, "folder-op")).toEqual(["folder-open"]);
  expect(matchGlyphs(names, "rocket")).toEqual([]);
});

test("the picker starts from the current icon and keeps each kind's value", () => {
  const blank = iconDraft(undefined, "atlas");
  expect(blank).toEqual({
    kind: "glyph",
    glyph: "folder-code",
    color: "pink",
    letters: "AS",
    emoji: "💻",
  });
  expect(draftIcon(blank)).toEqual({ kind: "glyph", name: "folder-code", color: "pink" });

  const monogram = iconDraft({ kind: "monogram", text: "W", color: "teal" }, "atlas");
  expect(monogram).toMatchObject({ kind: "monogram", letters: "W", color: "teal" });
  expect(draftIcon({ ...monogram, kind: "glyph" })).toEqual({
    kind: "glyph",
    name: "folder-code",
    color: "teal",
  });

  // A file icon is chosen elsewhere, so the picker opens on the icons.
  expect(iconDraft({ kind: "file", path: "logo.png" }, "atlas").kind).toBe("glyph");
});

test("a draft with no usable letters or emoji is not an icon", () => {
  const draft = iconDraft(undefined, "atlas");
  expect(draftIcon({ ...draft, kind: "monogram", letters: " ab " })).toEqual({
    kind: "monogram",
    text: "AB",
    color: "pink",
  });
  expect(draftIcon({ ...draft, kind: "monogram", letters: "--" })).toBeUndefined();
  expect(draftIcon({ ...draft, kind: "emoji", emoji: "x" })).toBeUndefined();
  expect(draftIcon({ ...draft, kind: "emoji", emoji: " 🚀 " })).toEqual({ kind: "emoji", emoji: "🚀" });
});

test("the icon row says what is chosen", () => {
  expect(iconSummary(undefined)).toBe("Automatic");
  expect(iconSummary({ kind: "glyph", name: "git-branch", color: "blue" })).toBe("Git Branch · blue");
  expect(iconSummary({ kind: "monogram", text: "W", color: "teal" })).toBe("W · teal");
  expect(iconSummary({ kind: "emoji", emoji: "🚀" })).toBe("🚀");
  expect(iconSummary({ kind: "file", path: "assets/logo.png" })).toBe("assets/logo.png");
});

test("only images are offered as an icon file, nearest the root first", () => {
  const paths = ["src/app.ts", "docs/img/logo.png", "favicon.ico", "public/Logo.SVG", "notes.txt"];
  expect(matchImages(paths, "")).toEqual(["favicon.ico", "public/Logo.SVG", "docs/img/logo.png"]);
  expect(matchImages(paths, "logo")).toEqual(["public/Logo.SVG", "docs/img/logo.png"]);
  expect(matchImages(paths, "logo", 1)).toEqual(["public/Logo.SVG"]);
  expect(matchImages(paths, "app")).toEqual([]);
});

test("pinned projects come first, and an open list keeps its order when a pin changes", () => {
  const ids = (list: { id: string }[]) => list.map((item) => item.id);
  const list = [
    { id: "a" },
    { id: "b", pinned: true as const },
    { id: "c" },
    { id: "d", pinned: true as const },
  ];
  expect(ids(orderProjects(list))).toEqual(["b", "d", "a", "c"]);
  const order = ["a", "b", "c"];
  expect(ids(keepOrder(orderProjects(list), order))).toEqual(["a", "b", "c", "d"]);
  expect(ids(keepOrder([{ id: "c" }, { id: "a" }], order))).toEqual(["a", "c"]);
});
