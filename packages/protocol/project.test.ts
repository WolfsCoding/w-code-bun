import { expect, test } from "bun:test";
import { firstEmoji, imageType, monogramText, parseProjectActions, parseProjectIcon } from "./project";

test("a monogram is one or two letters or numbers, in capitals", () => {
  expect(monogramText(" wc ")).toBe("WC");
  expect(monogramText("7")).toBe("7");
  expect(monogramText("é2")).toBe("É2");
  expect(monogramText("ｗ")).toBe("W");
  for (const text of ["", "abc", "a b", "-a", "🚀"]) expect(monogramText(text)).toBeUndefined();
});

test("an emoji icon is the first emoji of what was typed", () => {
  expect(firstEmoji(" 🚀🔥 ")).toBe("🚀");
  expect(firstEmoji("👩‍💻 dev")).toBe("👩‍💻");
  expect(firstEmoji("🇩🇪")).toBe("🇩🇪");
  expect(firstEmoji("1️⃣")).toBe("1️⃣");
  for (const text of ["", "rocket", "a🚀", "12"]) expect(firstEmoji(text)).toBeUndefined();
});

test("only an icon of a known shape is saved, without anything else it carried", () => {
  expect(parseProjectIcon({ kind: "glyph", name: "folder-git-2", color: "sky", extra: 1 })).toEqual({
    kind: "glyph",
    name: "folder-git-2",
    color: "sky",
  });
  expect(parseProjectIcon({ kind: "monogram", text: "wc", color: "rose" })).toEqual({
    kind: "monogram",
    text: "WC",
    color: "rose",
  });
  expect(parseProjectIcon({ kind: "emoji", emoji: "🧭" })).toEqual({ kind: "emoji", emoji: "🧭" });
  expect(parseProjectIcon({ kind: "file", path: "public/Logo.PNG" })).toEqual({
    kind: "file",
    path: "public/Logo.PNG",
  });
  for (const icon of [
    null,
    "rocket",
    { kind: "glyph", name: "Rocket", color: "sky" },
    { kind: "glyph", name: "rocket" },
    { kind: "emoji", emoji: "🧭🧭" },
    { kind: "file", path: "" },
    { kind: "file", path: "build.sh" },
    { kind: "image", path: "logo.png" },
  ])
    expect(parseProjectIcon(icon)).toBeUndefined();
});

test("actions are saved as one line commands, or not at all", () => {
  const check = { id: "a", name: "Check", command: "bun run check", icon: "test" };
  const dev = { id: "b", name: "Dev", command: "bun dev", icon: "play", shortcut: "Ctrl+Alt+D" };
  expect(parseProjectActions([])).toEqual([]);
  expect(parseProjectActions([{ ...check, name: " Check ", extra: 1 }, dev])).toEqual([
    { ...check, icon: "test" },
    { ...dev, icon: "play" },
  ]);
  for (const patch of [
    { id: "b" },
    { name: " " },
    { command: "" },
    { command: "echo one\rrm two" },
    { icon: "rocket" },
    { shortcut: "D" },
  ])
    expect(parseProjectActions([dev, { ...check, ...patch }])).toBeUndefined();
  for (const value of [null, {}, [null], ["bun dev"]])
    expect(parseProjectActions(value)).toBeUndefined();
});

test("an image type comes from the file extension", () => {
  expect(imageType("a/b/favicon.ICO")).toBe("image/x-icon");
  expect(imageType("logo.svg")).toBe("image/svg+xml");
  expect(imageType("logo")).toBeUndefined();
  expect(imageType("notes.md")).toBeUndefined();
});
