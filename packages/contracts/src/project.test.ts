import { expect, test } from "bun:test";
import { previewAddress } from "./preview";
import {
  firstEmoji,
  imageType,
  monogramText,
  parseProjectActions,
  parseProjectConfig,
  parseProjectIcon,
  type ProjectAction,
} from "./project";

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
  const check = { id: "a", name: "Check", command: "bun run check", icon: "test", shortcut: "F5" } as const;
  const dev = { id: "b", name: "Dev", command: "bun dev", icon: "play", shortcut: "Ctrl+Alt+D" };
  expect(parseProjectActions([])).toEqual([]);
  const conditional = { ...check, shortcutWhen: "threadOpen && !inputFocus" };
  expect(parseProjectActions([conditional])).toEqual([conditional]);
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
    { shortcut: "" },
    { shortcutWhen: "threadOpen &&" },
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

test("action limits apply to original lines and trimmed previews, and approvals are never imported", () => {
  const action = {
    id: " a ",
    name: " Run ",
    command: " run ",
    icon: "play",
    shortcut: " F5 ",
    previewUrl: " https://example.com ",
    runOnSettle: undefined,
    allowed: true,
    extra: null,
  };
  expect(parseProjectActions([action])).toStrictEqual([
    {
      id: " a ",
      name: "Run",
      command: "run",
      icon: "play",
      shortcut: " F5 ",
      previewUrl: "https://example.com",
    },
  ]);
  for (const [field, limit] of [
    ["id", 64],
    ["name", 100],
    ["command", 4096],
    ["shortcut", 40],
  ] as const) {
    const text = "a".repeat(limit);
    expect(parseProjectActions([{ ...action, [field]: text }])?.[0][field]).toBe(text);
    expect(parseProjectActions([{ ...action, [field]: " " + text }])).toBeUndefined();
  }
  const url = "https://example.com/".padEnd(2048, "a");
  expect(parseProjectActions([{ ...action, previewUrl: " " + url }])?.[0].previewUrl).toBe(url);
  expect(parseProjectActions([{ ...action, previewUrl: url + "a" }])).toBeUndefined();
  for (const field of ["async", "shortcut", "previewUrl", "runOnWorktreeCreate", "autoOpenPreview"])
    expect(parseProjectActions([{ ...action, [field]: null }])).toBeUndefined();
  const list = Array.from({ length: 101 }, (_, index) => ({ ...action, id: String(index) }));
  expect(parseProjectActions(list.slice(1))).toHaveLength(100);
  expect(parseProjectActions(list)).toBeUndefined();
});

test("w.json accepts a BOM, defaults the icon, and ignores untrusted script fields", () => {
  const config = {
    scripts: [{ name: " Test ", command: " bun test ", shortcut: 1, id: "caller", allowed: true }],
    ignoreRepositories: [".\\nested\\repo///"],
    defaultThreadEnvMode: "local",
    worktreeSubmodules: "top-level",
    iconPath: "icon.PNG",
    worktreeSparsePatternsPath: "patterns",
    futureOption: true,
  };
  expect(parseProjectConfig("\uFEFF" + JSON.stringify(config))).toStrictEqual({
    actions: [{ name: "Test", command: "bun test", id: "w.json/Test", icon: "play" }],
    ignored: ["nested/repo"],
    icon: "icon.PNG",
    sparsePatterns: "patterns",
    settings: { threadStart: "checkout", worktreeSubmodules: "top-level" },
  });
  expect(parseProjectConfig("{}")).toStrictEqual({ actions: [], ignored: [] });
});

test("w.json reports the first error in the original order, including ignored script fields", () => {
  const script = { name: "Run", command: "echo" };
  for (const [input, message] of [
    ["{", "is not valid JSON."],
    ["null", "holds no settings."],
    ["[]", "holds no settings."],
    [{ scripts: Array(51).fill(null) }, "needs a list of up to 50 scripts."],
    [{ scripts: [null], iconPath: 2 }, "has a mistake in script 1."],
    [
      { scripts: [script, { ...script, name: " Run" }] },
      "has a mistake in script 2 (Run). Another script has the same name.",
    ],
    [
      { scripts: [{ ...script, extra: "\u200b" }] },
      "has a mistake in script 1 (Run). It holds invisible characters.",
    ],
    [{ ignoreRepositories: [null], iconPath: 1 }, "needs a list of folders in ignoreRepositories."],
    [{ iconPath: "readme" }, "needs the path of an image in iconPath."],
    [{ worktreeSparsePatternsPath: " \t" }, "needs the path of a file in worktreeSparsePatternsPath."],
    [{ defaultThreadEnvMode: "checkout" }, 'needs "local" or "worktree" in defaultThreadEnvMode.'],
    [{ worktreeSubmodules: false }, 'needs "none", "top-level" or "recursive" in worktreeSubmodules.'],
  ] as const) {
    const text = typeof input === "string" ? input : JSON.stringify(input);
    expect(() => parseProjectConfig(text)).toThrow(new Error(message));
  }
});

test("an action keeps when it runs by itself and what it previews, and nothing that is off", () => {
  const setup = { id: "a", name: "Setup", command: "bun install", icon: "configure" } as const;
  const all = {
    runOnWorktreeCreate: true,
    async: false,
    runOnSettle: true,
    stopOnSettle: true,
    previewUrl: "http://localhost:3000",
    autoOpenPreview: true,
  };
  expect(parseProjectActions([{ ...setup, ...all }])).toEqual([{ ...setup, ...all } as ProjectAction]);
  expect(
    parseProjectActions([
      { ...setup, runOnWorktreeCreate: false, async: false, previewUrl: " ", autoOpenPreview: true },
    ]),
  ).toEqual([setup]);
  for (const patch of [
    { runOnSettle: "yes" },
    { async: 1 },
    { previewUrl: "http://example.com" },
    { previewUrl: "javascript:alert(1)" },
    { previewUrl: 3000 },
  ])
    expect(parseProjectActions([{ ...setup, ...patch }])).toBeUndefined();
});

test("a preview is an HTTPS page or a server on this computer", () => {
  for (const local of [
    "http://localhost:3000/a?b#c",
    "http://127.0.0.1",
    "https://[::1]:8443",
    "http://app.localhost",
  ])
    expect(previewAddress(local)?.local).toBeTrue();
  expect(previewAddress("https://example.com")?.local).toBeFalse();
  for (const text of [
    "localhost:3000",
    "http://example.com",
    "http://localhost.example.com",
    "http://user:pass@localhost",
    "file:///C:/index.html",
    "",
  ])
    expect(previewAddress(text)).toBeUndefined();
});
