import { afterAll, beforeAll, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { sourceFiles } from "@w-code/workspace/sourceFiles";
import { TextBuffer, caret, detectIndentation, lineStarts, location } from "./model";
import { replaceMatches } from "./replacement";
import { syntax } from "./syntax";

let server: ReturnType<typeof Bun.serve>;
let browser: Browser;
let page: Page;
let project: string;
const problems: string[] = [];
// A folder on disk that the language service reads the way it reads a workspace.
const projectFiles = {
  "tsconfig.json": JSON.stringify({
    compilerOptions: {
      strict: true,
      target: "ESNext",
      module: "ESNext",
      moduleResolution: "Bundler",
      types: ["bun"],
    },
    include: ["src"],
  }),
  "node_modules/@types/bun/package.json": '{ "name": "@types/bun", "types": "index.d.ts" }',
  "node_modules/@types/bun/index.d.ts": "declare namespace Bun { const version: string; }\n",
  "src/main.ts":
    'import { helper } from "./util";\nBun.version.toUpperCase();\nhelper(1);\nmissing();\n',
  "src/util.ts": "export function helper(n: number) {\n  return n * 2;\n}\n",
  "src/other.ts": "",
};
setDefaultTimeout(15000);
beforeAll(async () => {
  project = realpathSync(mkdtempSync(join(tmpdir(), "wcb-editor-")));
  for (const [path, text] of Object.entries(projectFiles)) {
    mkdirSync(dirname(join(project, path)), { recursive: true });
    writeFileSync(join(project, path), text);
  }
  const app = await Bun.build({
    entrypoints: [join(import.meta.dir, "test/harness.tsx")],
    target: "browser",
  });
  if (!app.success) throw new AggregateError(app.logs);
  expect(app.outputs.filter((asset) => asset.path.endsWith(".gz"))).toHaveLength(2);
  expect(await app.outputs.find((asset) => asset.path.endsWith("/harness.js"))!.text()).not.toContain(
    "createLanguageService(",
  );
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/api/sourceFiles") {
        const [root, files] = await request.json();
        return Response.json(sourceFiles(root, files));
      }
      if (path === "/")
        return new Response(
          '<!doctype html><link rel="stylesheet" href="/harness.css"><div id="root"></div><script type="module" src="/harness.js"></script>',
          {
            headers: {
              "Content-Type": "text/html",
              // The host's policy, which the language workers have to live with too.
              "Content-Security-Policy":
                "default-src 'self'; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; font-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; img-src 'self' data: blob:",
            },
          },
        );
      const asset = app.outputs.find((x) => x.path.endsWith(path));
      return asset ? new Response(asset) : new Response(null, { status: 404 });
    },
  });
  browser = await chromium.launch();
  page = await browser.newPage();
  page.setDefaultTimeout(3500);
  page.on("request", (r) => {
    if (new URL(r.url()).origin !== server.url.origin) problems.push("unexpected URL " + r.url());
  });
  page.on("pageerror", (e) => problems.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") problems.push(m.text());
  });
  page.on("response", (r) => {
    if (r.status() >= 400) problems.push(r.url());
  });
});
const input = () => page.getByRole("textbox", { name: /Code editor/ });
const content = () => input().inputValue();
const press = (key: string) => page.keyboard.press(key);
const type = (text: string) => page.keyboard.type(text);
const selection = () =>
  input().evaluate((node: HTMLTextAreaElement) =>
    node.value.slice(node.selectionStart, node.selectionEnd),
  );
const cursor = () => page.locator("#cursor").innerText();
beforeEach(async () => {
  await page.goto(server.url.href);
  await input().waitFor();
});
afterAll(async () => {
  await browser?.close();
  await server?.stop(true);
  rmSync(project, { recursive: true, force: true });
});

test("W Midnight typography, colors and native accessible input", async () => {
  for (const [selector, property, value] of [
    [".we-editor", "backgroundColor", "rgb(25, 26, 28)"],
    [".we-input", "caretColor", "rgb(117, 170, 255)"],
    [".we-active", "backgroundColor", "rgb(52, 54, 58)"],
    [".we-number", "lineHeight", "18px"],
    [".we-function", "color", "rgb(210, 168, 255)"],
    [".we-variable", "color", "rgb(255, 166, 87)"],
    [".we-keyword", "color", "rgb(255, 123, 114)"],
    [".we-string", "color", "rgb(165, 214, 255)"],
  ] as const) {
    expect(
      await page
        .locator(selector)
        .first()
        .evaluate((el, key) => getComputedStyle(el)[key], property),
    ).toBe(value);
  }
  expect(await input().getAttribute("aria-label")).toContain("search.ts");
  expect(await page.locator(".we-source").getAttribute("aria-hidden")).toBe("true");
  await press("Control+m");
  await press("Tab");
  expect(await input().evaluate((e) => e === document.activeElement)).toBe(false);
});
test("a large file opens with editable text and colors beyond the opening screen", async () => {
  await page.click("#long");
  await page.locator('[data-row="0"] .we-string').waitFor();
  await press("Control+End");
  await page.locator('[data-row="499"] .we-string').waitFor();
  await type(" // end");
  expect(await content()).toEndWith(" // end");
  await page.click("#search");
  await page.click("#long");
  await page.locator('[data-row="499"] .we-comment').waitFor();
  expect(await content()).toEndWith(" // end");
});
test("wrapped blocks stay aligned through blank lines, edits, jumps and resizing", async () => {
  await page.click("#wrap");
  await input().focus();
  await press("Control+a");
  const lines = Array.from({ length: 512 }, (_, i) =>
    i % 16 === 15 ? "" : "const sample" + i + " = '\t" + "漢字 word ".repeat(i % 23) + "';",
  );
  await page.keyboard.insertText(lines.join("\n"));
  const checkEnd = async () => {
    await input().evaluate((node) => (node.scrollTop = node.scrollHeight));
    await page.waitForFunction(() => {
      const area = document.querySelector(".we-input")!;
      const last = document.querySelector('[data-row="511"]');
      return (
        last &&
        Math.abs(
          area.getBoundingClientRect().top + area.clientHeight - last.getBoundingClientRect().bottom,
        ) < 1
      );
    });
    expect(await page.locator(".we-row").count()).toBeLessThan(80);
  };
  await checkEnd();
  await page.click("#reveal");
  await page.locator('[data-row="409"] .we-sel').waitFor();
  expect(await selection()).toBe("sample409");
  await page.keyboard.insertText("changed".repeat(50));
  await page.locator("#frame").evaluate((n) => (n.style.width = "480px"));
  await checkEnd();
  await press("Control+Home");
  await page.locator('[data-row="0"]').waitFor();
  expect(await input().evaluate((node) => node.scrollTop)).toBeLessThanOrEqual(1);
});
test("typing, tab switch, undo, redo, closing and reopening", async () => {
  const original = await content();
  await type("// unsaved");
  await press("Enter");
  await page.click("#project");
  expect(await content()).not.toContain("unsaved");
  await page.click("#search");
  expect(await cursor()).toBe("2:1");
  expect(await content()).toStartWith("// unsaved\n");
  await press("Control+z");
  await press("Control+z");
  expect(await content()).toBe(original);
  await press("Control+Shift+z");
  expect(await content()).toStartWith("// unsaved");
  await page.click("#close");
  await page.click("#search");
  expect(await content()).toBe(original);
});
test("save, go to line:column, find, navigate, replace all and undo", async () => {
  await press("Control+s");
  expect(await page.locator("#saves").innerText()).toBe("1");
  await press("Control+g");
  await type("4:9");
  await press("Enter");
  expect(await cursor()).toBe("4:9");
  await page.click("#find");
  await type("term");
  expect(await selection()).toBe("term");
  expect(await page.locator(".we-hit").count()).toBe(2);
  await press("Enter");
  expect(await cursor()).toStartWith("5:");
  await press("Shift+Enter");
  expect(await cursor()).toStartWith("4:");
  await page.getByLabel("Toggle replace").click();
  await page.getByRole("textbox", { name: "Replace" }).fill("keyword");
  await press("Control+Enter");
  await press("Escape");
  expect((await content()).match(/keyword/g)).toHaveLength(2);
  await press("Control+z");
  expect(await content()).not.toContain("keyword");
});
test("pair insertion, indent, outdent, line comments, move, duplicate, delete and paste", async () => {
  await press("Control+a");
  await press("Backspace");
  await type("if (ok) {");
  await press("Enter");
  await type("go();");
  expect(await content()).toBe("if (ok) {\n  go();\n}");
  await press("Control+/");
  expect(await content()).toContain("  // go();");
  await press("Control+/");
  await press("Alt+Shift+ArrowDown");
  await press("Shift+Tab");
  expect(await content()).toContain("  go();\ngo();");
  await press("Alt+ArrowUp");
  expect(await content()).toContain("\ngo();\n  go();");
  await press("Control+Shift+k");
  expect(await content()).toBe("if (ok) {\n  go();\n}");
  await press("Control+a");
  await press("Tab");
  expect(await content()).toBe("  if (ok) {\n    go();\n  }");
  await press("Shift+Tab");
  await press("Control+a");
  await page.keyboard.insertText("é界😀\nnew");
  expect(await content()).toBe("é界😀\nnew");
  await press("Control+z");
  expect(await content()).toStartWith("if");
});
test("offers local words from open files and accepts a suggestion", async () => {
  await page.click("#project");
  await page.click("#search");
  await press("Control+End");
  await type("const first = {} as Project;");
  await press("Enter");
  await type("first.");
  await page.getByRole("option", { name: "tags", exact: true }).click();
  expect(await content()).toEndWith("first.tags");
  await type(" + sea");
  await press("Control+Space");
  await page.getByRole("option", { name: "searchProjects", selected: true }).waitFor({ timeout: 8000 });
  await press("Tab");
  expect(await content()).toEndWith(" + searchProjects");
});
test("mouse selection, keyboard extension and line gutter", async () => {
  await input().dblclick({ position: { x: 14, y: 10 } });
  expect((await selection()).trim()).toBe("import");
  await page.locator(".we-number").nth(3).click();
  expect(await selection()).toBe("  const term = query.trim().toLowerCase();\n");
  await press("ArrowLeft");
  await press("Shift+End");
  expect(await selection()).toContain("const term");
});
test("scroll, selection and independent views survive switches, wrap and resize", async () => {
  await page.click("#long");
  await page.click("#reveal");
  await page.locator('[data-row="409"]').waitFor();
  expect(await selection()).toBe("sample409");
  const top = () => input().evaluate((n) => n.scrollTop);
  const old = await top();
  expect(old).toBeGreaterThan(6800);
  await page.click("#view");
  expect(await top()).toBe(0);
  await page.click("#view");
  expect(await top()).toBe(old);
  expect(await selection()).toBe("sample409");
  await press("End");
  await type("!");
  expect(await input().evaluate((n) => n.scrollLeft)).toBeGreaterThan(0);
  expect(await page.locator("#text").textContent()).toContain("\r\n");
  await page.click("#wrap");
  await page.locator("#frame").evaluate((n) => {
    (n as HTMLElement).style.width = "480px";
  });
  await page.click("#reveal");
  await page.waitForFunction(() => {
    const r = document.querySelector('[data-row="409"]')!.getBoundingClientRect();
    return r.top > 30 && r.bottom < 430;
  });
  expect(await input().evaluate((n) => n.scrollWidth === n.clientWidth)).toBe(true);
  expect((await page.locator(".we-editor").boundingBox())?.width).toBe(480);
});
test("host reload is undoable without echo", async () => {
  const original = await content();
  await page.click("#reload");
  expect(await content()).toBe("// reloaded\n");
  expect(await page.locator("#text").textContent()).toBe("");
  await input().focus();
  await press("Control+z");
  expect(await content()).toBe(original);
});

test("disk updates keep selection direction across focus, tab remount, undo and redo", async () => {
  await page.goto(server.url.href + "?reload");
  const raw = await content();
  const range = () =>
    input().evaluate((node: HTMLTextAreaElement) => [
      node.selectionStart,
      node.selectionEnd,
      node.selectionDirection,
      node === document.activeElement,
    ]);
  // Dispatch a host update without moving focus out of the editor.
  const append = () => page.locator("#external").evaluate((button: HTMLButtonElement) => button.click());
  for (const direction of ["forward", "backward"] as const) {
    const before = await content();
    const expected = [158, 165, direction, true];
    await input().evaluate((node: HTMLTextAreaElement, dir) => {
      node.focus();
      node.setSelectionRange(158, 165, dir);
    }, direction);
    await append();
    expect(await content()).toBe(before + "// external\n");
    expect(await range()).toEqual(expected);
    await page.click("#project");
    await append();
    await page.click("#search");
    expect(await content()).toBe(before + "// external\n// external\n");
    expect(await range()).toEqual(expected);
    if (before === raw) expect(await page.locator("#text").textContent()).toBe("");
    await press("Control+z");
    expect(await content()).toBe(before + "// external\n");
    expect(await range()).toEqual(expected);
    await press("Control+y");
    expect(await content()).toBe(before + "// external\n// external\n");
    expect(await range()).toEqual(expected);
  }
  expect(await page.locator("#saves").textContent()).toBe("0");
});

test("a completed unchanged read ends restoration before the next external edit", async () => {
  for (const mode of ["live", "hidden", "pending", "confirmed"]) {
    await page.goto(server.url.href + "?reload");
    const original = await content();
    const start = original.indexOf("const term");
    const host = (id: string) =>
      page.locator(id).evaluate((button: HTMLButtonElement) => button.click());
    await input().evaluate((node: HTMLTextAreaElement, offset) => {
      node.setSelectionRange(offset, offset + 5, "backward");
    }, start);
    await host("#confirm");
    if (mode !== "live") {
      await page.click("#project");
      if (mode !== "hidden") await page.click("#search");
      if (mode === "confirmed") await host("#confirm");
    }
    await host("#prepend");
    if (mode === "hidden") await page.click("#search");
    const updated = "// alpha\n// beta\n// gamma\n" + original;
    expect(await content()).toBe(updated);
    const dormant = mode === "hidden" || mode === "pending";
    const at = dormant ? updated.indexOf("import") + 2 : updated.indexOf("const term");
    expect(await selection()).toBe(updated.slice(at, at + 5));
    expect(await input().evaluate((e: HTMLTextAreaElement) => e.selectionDirection)).toBe("backward");
    await page.keyboard.insertText("~");
    expect(await content()).toBe(updated.slice(0, at) + "~" + updated.slice(at + 5));
    await press("Control+z");
    expect(await content()).toBe(updated);
    expect(await selection()).toBe(updated.slice(at, at + 5));
    await press("Control+y");
    expect(await content()).toBe(updated.slice(0, at) + "~" + updated.slice(at + 5));
  }
});

test("sibling typing, undo and redo move a passive selection through character edits", async () => {
  await page.goto(server.url.href + "?options");
  await page.click("#split");
  const left = input().first();
  const right = input().nth(1);
  const range = () =>
    left.evaluate((node: HTMLTextAreaElement) => [
      node.selectionStart,
      node.selectionEnd,
      node.selectionDirection,
      node.value.slice(node.selectionStart, node.selectionEnd),
    ]);
  for (const direction of ["forward", "backward"] as const) {
    await left.evaluate(
      (node: HTMLTextAreaElement, dir) => node.setSelectionRange(7, 11, dir),
      direction,
    );
    await right.focus();
    await press("Control+Home");
    await type("abc");
    expect(await range()).toEqual([10, 14, direction, "type"]);
    await press("Control+z");
    expect(await range()).toEqual([7, 11, direction, "type"]);
    await press("Control+y");
    expect(await range()).toEqual([10, 14, direction, "type"]);
    await press("Control+z");
  }
});

test("painted selection fills full rows under text, drops the line band and dims when unfocused", async () => {
  await page.goto(server.url.href + "?options");
  await page.click("#split");
  const left = input().first();
  const right = input().nth(1);
  const pane = page.locator(".we-editor").first();
  const fill = () =>
    pane.locator(".we-sel").evaluateAll((nodes) =>
      nodes.map((n) => {
        const box = n.getBoundingClientRect(),
          row = n.closest(".we-row")!.getBoundingClientRect();
        return [n.textContent, getComputedStyle(n).backgroundColor, box.top - row.top, box.height];
      }),
    );
  // Wait for the selectionchange render that paints the given text.
  const select = async (start: number, end: number, painted: string) => {
    await left.evaluate(
      (node: HTMLTextAreaElement, [a, b]) => node.setSelectionRange(a, b, "backward"),
      [start, end],
    );
    await page.waitForFunction(
      (text) =>
        Array.from(
          document.querySelector(".we-editor")!.querySelectorAll(".we-sel"),
          (n) => n.textContent,
        ).join("") === text,
      painted,
    );
  };
  await left.focus();
  await select(7, 11, "type");
  expect(await fill()).toEqual([["type", "rgba(53, 87, 132, 0.5)", 0, 18]]);
  expect(await pane.locator(".we-active").count()).toBe(0);
  expect(await pane.locator(".we-head").count()).toBe(1);
  expect(
    await input()
      .first()
      .evaluate((n) => getComputedStyle(n, "::selection").backgroundColor),
  ).toBe("rgba(0, 0, 0, 0)");
  // Selecting across a line break paints one character cell past the line end.
  await select(36, 44, "ect';e");
  expect(await pane.locator(".we-eol").count()).toBe(2);
  const eol = await pane
    .locator(".we-eol")
    .first()
    .evaluate((n) => getComputedStyle(n, "::after").width);
  expect(parseFloat(eol)).toBeGreaterThan(6);
  // Edges round where they stick out past the neighbour line and notch where they step in.
  expect(
    await pane
      .locator("[class*='we-notch'], .we-tl, .we-tr, .we-bl, .we-br")
      .evaluateAll((nodes) =>
        nodes.map((n) => n.className.match(/we-(notch-\w+|n[tb]|[tb][lr])\b/g)!.join(" ")),
      ),
  ).toEqual([
    "we-notch-start we-nb",
    "we-tl",
    "we-tr we-br",
    // The blank line's cell and the last line both end at column 1.
    "we-tl",
    "we-notch-eol we-notch-end we-nt",
    "we-bl we-br",
  ]);
  await select(7, 11, "type");
  await right.focus();
  await press("Control+Home");
  await type("abc");
  expect(await fill()).toEqual([["type", "rgba(67, 81, 107, 0.38)", 0, 18]]);
  expect(await pane.locator(".we-active").count()).toBe(0);
  await select(10, 10, "");
  expect(await pane.locator(".we-active").count()).toBe(1);
  await right.focus();
  await press("Control+z");
});

test("word occurrences follow caret moves and clear on edits and blur, selection occurrences stay", async () => {
  const marks = (kind: string) =>
    page.locator(".we-source ." + kind).evaluateAll((nodes) => nodes.map((n) => n.textContent));
  const shown = (kind: string, texts: string[]) =>
    page.waitForFunction(
      ([kind, texts]) =>
        JSON.stringify(
          Array.from(document.querySelectorAll(".we-source ." + kind), (n) => n.textContent),
        ) === texts,
      [kind, JSON.stringify(texts)] as const,
      { timeout: 8000 },
    );
  const at = (start: number, end = start) =>
    input().evaluate((n: HTMLTextAreaElement, [a, b]) => n.setSelectionRange(a, b), [start, end]);
  const text = await content();
  await input().focus();
  // The caret in query.trim() highlights the parameter as a write and the use as a read.
  await at(text.indexOf("query.trim") + 2);
  await shown("we-word-strong", ["query"]);
  await shown("we-word", ["query"]);
  await type("x");
  await shown("we-word", []);
  await press("Backspace");
  await press("ArrowLeft");
  await shown("we-word", ["query"]);
  await input().blur();
  await shown("we-word", []);
  await input().focus();
  const projects = text.indexOf("projects");
  await at(projects, projects + "projects".length);
  // Like W Code, other matches ignore case and word boundaries unless Find says otherwise.
  await shown("we-occurrence", ["Projects", "projects"]);
  await shown("we-word-strong", ["projects"]);
  await input().blur();
  await shown("we-word-strong", []);
  expect(await marks("we-occurrence")).toEqual(["Projects", "projects"]);
  // W Code halves the selection highlight alpha without text focus.
  expect(
    await page
      .locator(".we-source .we-occurrence")
      .first()
      .evaluate((n) => getComputedStyle(n).backgroundImage),
  ).toContain("rgba(56, 114, 190, 0.19)");
});

test("a split keeps its selection between replacements and grows at either typing edge", async () => {
  for (const dir of ["forward", "backward"] as const) {
    await page.goto(server.url.href + "?options");
    await page.click("#split");
    const active = input().first();
    const sibling = input().nth(1);
    const original = await active.inputValue();
    const start = original.indexOf("const term");
    const range = () =>
      sibling.evaluate((node: HTMLTextAreaElement) => [
        node.selectionStart,
        node.selectionDirection,
        node.value.slice(node.selectionStart, node.selectionEnd),
      ]);
    await sibling.evaluate(
      (node: HTMLTextAreaElement, { start, dir }) => node.setSelectionRange(start, start + 10, dir),
      { start, dir },
    );
    await active.focus();
    await press("Control+h");
    await page.getByRole("textbox", { name: "Find", exact: true }).fill("query");
    await page.getByRole("textbox", { name: "Replace", exact: true }).fill("searchTerm");
    await press("Control+Enter");
    await press("Escape");
    const moved = start + 5;
    expect(await active.inputValue()).toBe(original.replaceAll("query", "searchTerm"));
    expect(await range()).toEqual([moved, dir, "const term"]);
    await press("Control+z");
    expect(await range()).toEqual([start, dir, "const term"]);
    await press("Control+y");
    expect(await range()).toEqual([moved, dir, "const term"]);
    for (const edge of [0, 10]) {
      await active.evaluate(
        (node: HTMLTextAreaElement, at) => node.setSelectionRange(at, at),
        moved + edge,
      );
      await type("X");
      const expected = [moved, dir, edge ? "const termX" : "Xconst term"];
      expect(await range()).toEqual(expected);
      await press("Control+z");
      expect(await range()).toEqual([moved, dir, "const term"]);
      await press("Control+y");
      expect(await range()).toEqual(expected);
      await press("Control+z");
    }
  }
});

test("sibling mapping uses each capture length and the exact insertion point in a repeated run", () => {
  const buffer = new TextBuffer("A.BBB.middle.CC");
  const original = { start: 6, end: 12, backward: true };
  const matches = Array.from(buffer.text.matchAll(/[A-Z]+/g), (match) => {
    const start = match.index,
      end = start + match[0].length;
    return { start, end, captures: [[start, end] as [number, number]] };
  });
  const change = replaceMatches(buffer.text, matches, {
    mode: "replace",
    query: "[A-Z]+",
    replacement: "$0$0",
    regex: true,
    matchCase: true,
    whole: false,
    preserveCase: false,
  })!;
  buffer.change(change.text, caret(0), change.selection, false, change.replacements);
  const moved = buffer.siblingSelection(original);
  expect(moved).toEqual({ start: 10, end: 16, backward: true });
  expect(buffer.text.slice(moved.start, moved.end)).toBe("middle");
  buffer.history();
  expect(buffer.siblingSelection(moved)).toEqual(original);
  buffer.history(true);
  expect(buffer.siblingSelection(original)).toEqual(moved);

  const repeated = new TextBuffer("abbb");
  repeated.change("abbbb", caret(1), caret(2), true);
  expect(repeated.siblingSelection({ start: 0, end: 1 })).toMatchObject({ start: 0, end: 2 });
  expect(repeated.siblingSelection(caret(1))).toEqual(caret(2));
  repeated.history();
  expect(repeated.siblingSelection(caret(2))).toEqual(caret(1));
});

test("reload of a pinned comparison source preserves both endpoints and clamps truncations", () => {
  const source = Array.from(
    { length: 180 },
    (_, i) => "export const item" + String(i + 1).padStart(3, "0") + " = " + (i + 1) + ";",
  ).join("\n");
  const updated = source.replace("158 = 158;", "158 = 1580;").replaceAll("\n", "\r\n");
  for (const backward of [true, false]) {
    const b = new TextBuffer(source);
    const range = { ...location(source, lineStarts(source), 7, 3, 7), backward };
    expect(range).toEqual({ start: 158, end: 165, backward });
    expect(b.reload(updated, range)).toEqual(range);
    expect(b.history()).toEqual(range);
    expect(b.value).toBe(source);
    expect(b.history(true)).toEqual(range);
    expect(b.value).toBe(updated);
    expect(b.reload(b.text.slice(0, 162), range)).toEqual(caret(162));
    expect(b.history()).toEqual(range);
    expect(b.history(true)).toEqual(caret(162));
    expect(b.reload("", caret(162))).toEqual(caret(0));
    expect(b.history()).toEqual(caret(162));
    expect(b.history(true)).toEqual(caret(0));
  }
});

test("mixed endings, clamped locations, comments and quoted brackets", () => {
  const b = new TextBuffer("α\r\nb\nc\r");
  b.change(b.text + "!", caret(6), caret(7));
  b.history();
  expect(b.value).toBe("α\r\nb\nc\r");
  expect(location(b.text, lineStarts(b.text), 99, 99)).toEqual({ start: 6, end: 6 });
  const code = "/* [\n] */ function constructor() { return ')'; }";
  const { pairs, rows } = syntax(code, "a.ts", lineStarts(code));
  expect(pairs.size).toBe(4);
  expect(rows[1][0].kind).toBe("comment");
});

test("plain text does not request the compiler and JS loads one local worker on demand", async () => {
  await page.goto(server.url.href + "?fixture=plain#plain");
  await input().waitFor();
  expect(await content()).toBe("Plain text only");
  await type("Text ");
  await press("Control+Space");
  await press("Escape");
  await page.waitForTimeout(650);
  expect(page.workers()).toHaveLength(0);
  const assets = () =>
    page.evaluate(
      () => performance.getEntriesByType("resource").filter((x) => x.name.endsWith(".gz")).length,
    );
  expect(await assets()).toBe(0);
  await page.click("#check");
  const issue = page.locator(".we-problem").first();
  await issue.waitFor({ timeout: 8000 });
  expect(await issue.innerText()).toBe("toUpperCase");
  expect(await assets()).toBe(1);
  expect(page.workers()).toHaveLength(1);
  await press("F8");
  expect(await selection()).toBe("toUpperCase");
  const hint = page.getByRole("tooltip");
  expect(await hint.innerText()).toContain("ts(2339)");
  await page.keyboard.insertText("toFixed");
  await issue.waitFor({ state: "detached" });
  await press("Control+End");
  await type("sample.total.");
  const list = page.getByRole("listbox", { name: "Suggestions" });
  await list.getByRole("option", { name: "toFixed", exact: true }).click();
  expect(await content()).toEndWith("sample.total.toFixed");
  expect(await assets()).toBe(1);
});

test("large sources and a missing worker API keep basic editing available", async () => {
  await press("Control+a");
  await page.keyboard.insertText("//" + "a".repeat(200_001));
  await page.waitForTimeout(600);
  expect(page.workers()).toHaveLength(0);
  expect(
    await page.evaluate(() =>
      performance.getEntriesByType("resource").some((r) => r.name.endsWith(".gz")),
    ),
  ).toBe(false);
  await page.evaluate(() => Object.defineProperty(window, "Worker", { value: undefined }));
  await press("Control+z");
  expect(await content()).toStartWith("import type");
  await press("Control+End");
  await type("sea");
  await press("Control+Space");
  await page.getByRole("option", { name: "searchProjects", selected: true }).waitFor();
  await press("Tab");
  expect(await content()).toEndWith("searchProjects");
  await press("Control+s");
  expect(await page.locator("#saves").innerText()).toBe("1");
});

test("TypeScript diagnostics and quick info reflect live edits without executing the file", async () => {
  await press("Control+a");
  await page.keyboard.insertText(
    "throw new Error('must never execute');\nconst count: number = 'bad';\nfunction greet(term: string) { return term.trim(); }\n",
  );
  const issue = page.locator(".we-problem").first();
  await issue.waitFor({ timeout: 8000 });
  expect(await issue.innerText()).toBe("count");
  const point = await issue.boundingBox();
  await page.mouse.move(point!.x + 5, point!.y + 6);
  const tooltip = page.getByRole("tooltip");
  await tooltip.getByText(/not assignable/).waitFor();
  expect(await tooltip.innerText()).toContain("ts(2322)");
  // The pointer may rest on the popup, which covers the next line. Leaving both closes it.
  await page.mouse.move(point!.x + 400, point!.y + 200);
  await tooltip.waitFor({ state: "detached" });
  const param = await page.locator(".we-source").getByText("term", { exact: true }).last().boundingBox();
  await page.mouse.move(param!.x + 4, param!.y + 5);
  await tooltip.getByText("(parameter) term: string", { exact: true }).waitFor();
  await press("Escape");
  await press("Control+Home");
  await press("ArrowDown");
  await press("End");
  await press("Shift+Home");
  await page.keyboard.insertText("const count: number = 42;");
  await issue.waitFor({ state: "detached" });
  await page.waitForTimeout(700);
  expect(await page.locator(".we-problem").count()).toBe(0);
  await press("Control+Home");
  await press("ArrowDown");
  for (let i = 0; i < 7; i++) await press("ArrowRight");
  await press("Control+k");
  await press("Control+i");
  await tooltip.getByText("const count: number").waitFor();
});

test("semantic suggestions resolve an unsaved imported interface and ignore unrelated words", async () => {
  await page.click("#project");
  await press("Control+Home");
  await press("End");
  await press("Enter");
  await type("priority: number;");
  await page.click("#search");
  await press("Control+End");
  await type("const row = {} as Project;");
  await press("Enter");
  await type("row.");
  const list = page.getByRole("listbox", { name: "Suggestions" });
  await list.waitFor({ timeout: 8000 });
  expect(await list.getByRole("option").allTextContents()).toEqual(["name", "priority", "tags"]);
  await type("pr");
  await list.getByRole("option", { name: "priority" }).waitFor();
  await press("Tab");
  expect(await content()).toEndWith("row.priority");
  await type(".");
  await press("Escape");
  await page.waitForTimeout(500);
  expect(await page.getByRole("listbox").count()).toBe(0);
  await page.click("#notes");
  await page.waitForTimeout(510);
  expect(await page.locator(".we-problem").count()).toBe(0);
});

const caretAt = (offset: number) =>
  input().evaluate((n: HTMLTextAreaElement, at) => n.setSelectionRange(at, at), offset);
const openProject = async (file: string, more = "") => {
  await page.goto(
    server.url.href +
      "?project=" +
      encodeURIComponent(project) +
      "&file=" +
      encodeURIComponent(file) +
      more,
  );
  await input().waitFor();
  await input().focus();
};

test("a project on disk checks against its own configuration and installed types", async () => {
  await openProject("src/main.ts");
  await page.locator(".we-problem").first().waitFor({ timeout: 10000 });
  // `Bun` comes from node_modules/@types and `helper` from an unopened file.
  expect(await page.locator(".we-problem").allTextContents()).toEqual(["missing"]);
  const text = await content();
  await caretAt(text.indexOf("helper(1)") + 2);
  await press("F12");
  await page.locator("#opened").getByText("src/util.ts:1:17:6").waitFor();
});

test("renaming a declaration hands the edits of other files to the owner", async () => {
  await openProject("src/util.ts");
  await caretAt((await content()).indexOf("helper") + 2);
  await press("F2");
  const name = page.getByRole("textbox", { name: "New name" });
  expect(await name.inputValue()).toBe("helper");
  await name.fill("twice");
  await press("Enter");
  await page.waitForFunction(() =>
    document.querySelector("textarea")!.value.startsWith("export function twice(n: number)"),
  );
  expect(await input().evaluate((node) => node === document.activeElement)).toBe(true);
  expect(JSON.parse(await page.locator("#renamed").innerText())).toEqual([
    {
      path: "src/main.ts",
      edits: [
        { start: 9, end: 15, text: "twice", expect: "helper" },
        { start: 60, end: 66, text: "twice", expect: "helper" },
      ],
    },
  ]);
});

test("a rename the owner could not finish takes the old name back in this file", async () => {
  await openProject("src/util.ts", "&refuse");
  const before = await content();
  await caretAt(before.indexOf("helper") + 2);
  await press("F2");
  await page.getByRole("textbox", { name: "New name" }).fill("twice");
  await press("Enter");
  await page.locator(".we-note").getByText("so nothing was renamed").waitFor();
  expect(await page.locator("#renamed").innerText()).toContain('"text":"twice"');
  expect(await content()).toBe(before);
  expect(await input().evaluate((node: HTMLTextAreaElement) => node.selectionStart)).toBe(
    before.indexOf("helper") + 2,
  );
});

test("a suggestion from an unopened file brings its import", async () => {
  await openProject("src/other.ts");
  await type("hel");
  const option = page.getByRole("option", { name: "helper", exact: true });
  await option.waitFor({ timeout: 10000 });
  expect(await option.getAttribute("aria-description")).toBe("./util");
  await press("Tab");
  await page.waitForFunction(
    () => document.querySelector("textarea")!.value === 'import { helper } from "./util";\n\nhelper',
  );
  await type("(");
  await page.locator(".we-help b").getByText("n: number", { exact: true }).waitFor();
});

test("suggestions match the words of a name, commit on a character and show parameters", async () => {
  await press("Control+End");
  await type("seaP");
  const option = page.getByRole("option", { name: "searchProjects", selected: true });
  await option.waitFor({ timeout: 8000 });
  expect(await option.locator("b").allTextContents()).toEqual(["sea", "P"]);
  await page
    .locator(".we-info")
    .getByText(/^function searchProjects\(/)
    .waitFor();
  await type("(");
  expect(await content()).toEndWith("\nsearchProjects()");
  const parameter = page.locator(".we-help b");
  await parameter.getByText("projects: Project[]", { exact: true }).waitFor();
  await type("[], ");
  await parameter.getByText("query: string", { exact: true }).waitFor();
  await press("Escape");
  await page.locator(".we-help").waitFor({ state: "detached" });
  expect(await content()).toEndWith("\nsearchProjects([], )");
});

test("quick fix, format, go to definition and rename edit the file through the service", async () => {
  await press("Control+a");
  await page.keyboard.insertText(
    "const sample = 1;\nexport function show(term: string) {\n  const unused = 2;\n  return   term + sampel;\n}\n",
  );
  await page.locator(".we-problem").waitFor({ timeout: 8000 });
  expect(await page.locator(".we-problem").allTextContents()).toEqual(["sampel"]);
  // Nothing reads `sample` while the name is misspelled.
  expect(await page.locator(".we-unused").allTextContents()).toEqual(["sample", "unused"]);
  await caretAt((await content()).indexOf("sampel") + 2);
  await press("Control+.");
  const fixes = page.getByRole("listbox", { name: "Quick fixes" });
  await fixes.getByRole("option", { name: "Change spelling to 'sample'", selected: true }).waitFor();
  await press("Enter");
  expect(await content()).toContain("  return   term + sample;");
  await press("Shift+Alt+F");
  await page.waitForFunction(() =>
    document.querySelector("textarea")!.value.includes("\n  return term + sample;\n"),
  );
  await caretAt((await content()).lastIndexOf("term") + 1);
  await press("F12");
  await page.waitForFunction(() => {
    const node = document.querySelector("textarea")!;
    return (
      node.selectionStart === node.value.indexOf("term") && node.selectionEnd === node.selectionStart + 4
    );
  });
  await press("F2");
  await page.getByRole("textbox", { name: "New name" }).fill("word");
  await press("Enter");
  await page.waitForFunction(
    () =>
      document.querySelector("textarea")!.value ===
      "const sample = 1;\nexport function show(word: string) {\n  const unused = 2;\n  return word + sample;\n}\n",
  );
  await press("Control+z");
  expect(await content()).toContain("show(term: string)");
});

test("a JSX tag closes itself and Escape drops suggestions that are still on their way", async () => {
  await page.click("#page");
  await press("Control+End");
  await type("const a = <div>");
  await page.waitForFunction(() => document.querySelector("textarea")!.value.endsWith("<div></div>"));
  await type("x");
  expect(await content()).toEndWith("const a = <div>x</div>");
});

test("CSS, HTML and JSON get problems, suggestions, tag closing and formatting from one worker", async () => {
  const list = page.getByRole("listbox", { name: "Suggestions" });
  await page.click("#style");
  const warning = page.locator(".we-warning").first();
  await warning.waitFor({ timeout: 8000 });
  expect(await warning.innerText()).toBe("colr");
  await press("Control+End");
  await type("p {\nbackgr");
  await list.getByRole("option", { name: "background-color", exact: true }).waitFor();
  expect(await page.locator(".we-info").innerText()).toContain("background color");
  await press("Tab");
  await type("red");
  expect(await content()).toContain("background-color: red;");

  await page.click("#site");
  await press("Control+End");
  await type("<sec");
  await list.getByRole("option", { name: "section", exact: true }).waitFor();
  await press("Tab");
  await type(">");
  await page.waitForFunction(() =>
    document.querySelector("textarea")!.value.endsWith("<section></section>"),
  );
  await type("x");
  expect(await content()).toEndWith("<section>x</section>");

  await page.click("#data");
  const error = page.locator(".we-problem").first();
  await error.waitFor();
  await press("F8");
  expect(await page.getByRole("tooltip").innerText()).toContain("Trailing comma");
  await press("Shift+Alt+f");
  await page.waitForFunction(() => document.querySelector("textarea")!.value.includes('"name": "w"'));
  expect(await content()).toMatch(/^\{\n +"name": "w",\n +"tags": \[\n/);

  await page.click("#package");
  await warning.waitFor();
  expect(await warning.innerText()).toBe('"yes"');
  await press("Control+Home");
  await press("End");
  await press("Enter");
  await type('"type');
  await list.getByRole("option", { name: "type", exact: true }).waitFor();
  expect(await page.locator(".we-info").innerText()).toContain("ES modules");
  await press("Tab");
  await list.getByRole("option", { name: '"module"', exact: true }).waitFor();
  await press("ArrowDown");
  await press("Tab");
  expect(await content()).toStartWith('{\n  "type": "module",\n  "name": "w"');
  expect(page.workers()).toHaveLength(1);
});

test("W Midnight operator, numeric and guide geometry follow the Orbit fixture", async () => {
  await press("Control+a");
  await page.keyboard.insertText(
    "  limit?: number;\n  const { query, limit = 10 } = options;\n    if (!term || !query) {}\n  const id = (x: number) => x;",
  );
  for (const [word, color] of [
    ["=", "rgb(212, 212, 212)"],
    ["?:", "rgb(212, 212, 212)"],
    ["!", "rgb(212, 212, 212)"],
    ["||", "rgb(212, 212, 212)"],
    ["10", "rgb(181, 206, 168)"],
    ["=>", "rgb(255, 123, 114)"],
  ]) {
    expect(
      await page
        .locator(".we-source")
        .getByText(word, { exact: true })
        .first()
        .evaluate((n) => getComputedStyle(n).color),
    ).toBe(color);
  }
  for (const row of [0, 1, 2]) {
    const el = page.locator('[data-row="' + row + '"]');
    const guide = await el.locator(".we-guides").boundingBox();
    const token = await el.locator("span").first().boundingBox();
    expect(guide!.x + guide!.width).toBeLessThan(token!.x);
  }
});
const find = () => page.getByRole("textbox", { name: "Find", exact: true });
const replacement = () => page.getByRole("textbox", { name: "Replace", exact: true });
const regex = () => page.getByRole("button", { name: "Use Regular Expression" });
const inSelection = () => page.getByRole("button", { name: "Find in Selection" });
const preserveCase = () => page.getByRole("button", { name: "Preserve Case" });
const scopedRows = () => page.locator(".we-row.we-scope");
const scopeLines = () => scopedRows().locator(".we-code").allTextContents();
const count = (label: string) =>
  page.locator(".we-strip [role=status]").getByText(label, { exact: true }).waitFor();

const rowAt = (index: number) => page.locator('[data-row="' + index + '"]');
async function checkFindSpace(exposed = 0) {
  const bar = (await page.locator(".we-find").boundingBox())!;
  const first = (await rowAt(0).locator(".we-code").boundingBox())!;
  const gutter = (await rowAt(0).locator(".we-number").boundingBox())!;
  const area = (await input().boundingBox())!;
  const gap = Math.ceil(bar.height);
  expect(first.y).toBe(area.y + exposed);
  expect(gutter.y).toBe(first.y);
  expect(await input().evaluate((n) => parseFloat(getComputedStyle(n).paddingTop) - n.scrollTop)).toBe(
    exposed,
  );
  return gap;
}

test("Find and Replace overlay line one and seed the live Ctrl+Home sequence without moving the caret", async () => {
  const pane = (await page.locator(".we-editor").boundingBox())!;
  await press("Control+Home");
  for (const [key, height, position] of [
    ["f", 33, "1:1"],
    ["h", 62, "1:1"],
    ["f", 33, "1:42"],
  ] as const) {
    if (position === "1:42") await press("End");
    await press("Control+" + key);
    await checkFindSpace();
    expect(await page.locator(".we-find").boundingBox()).toEqual({
      x: pane.x + pane.width - 446,
      y: pane.y + 4,
      width: 419,
      height,
    });
    expect(await cursor()).toBe(position);
    expect(await selection()).toBe("");
    expect(await find().inputValue()).toBe("import");
    await count("1 of 1");
    if (key === "f")
      expect(
        await find().evaluate((n: HTMLInputElement) => [
          document.activeElement === n,
          n.selectionStart,
          n.selectionEnd,
        ]),
      ).toEqual([true, 0, 6]);
    else expect(await replacement().evaluate((n) => document.activeElement === n)).toBe(true);
    await press("Escape");
  }
});

test("typing a covered match, reopening Find and pressing F3 preserve the top row until wheel scroll", async () => {
  await page.locator("#frame").evaluate((n) => (n.style.width = "663px"));
  await press("Control+Home");
  await press("Control+f");
  await press("Escape");
  await press("End");
  await press("Control+f");
  await press("Control+a");
  await type("from");
  for (const phase of ["typed", "reopen", "f3"]) {
    if (phase === "reopen") {
      await press("Escape");
      await press("Control+f");
    }
    if (phase === "f3") await press("F3");
    expect(await selection()).toBe("from");
    expect(await checkFindSpace()).toBe(33);
    const bar = (await page.locator(".we-find").boundingBox())!;
    const hit = (await page.locator(".we-current").boundingBox())!;
    expect(hit.x).toBeGreaterThan(bar.x);
    expect(hit.y).toBeLessThan(bar.y + bar.height);
  }
  const area = (await input().boundingBox())!;
  await page.mouse.move(area.x + 10, area.y + 120);
  await page.mouse.wheel(0, -200);
  await page.waitForFunction(
    (y) => document.querySelector(".we-code")!.getBoundingClientRect().y === y,
    area.y + 33,
  );
  await checkFindSpace(33);
  await press("Escape");
  expect((await rowAt(0).boundingBox())!.y).toBe(area.y);
});

for (const key of ["f", "h"]) {
  test("a covered selection exposes the initial 33px zone once on Ctrl+" + key, async () => {
    await page.locator("#frame").evaluate((n) => (n.style.width = "663px"));
    await input().evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(24, 28));
    await press("Control+" + key);
    expect(await find().inputValue()).toBe("from");
    expect(await checkFindSpace(33)).toBe(key === "f" ? 33 : 62);
    await press("Escape");
    await press("Control+" + key);
    expect(await selection()).toBe("from");
    await checkFindSpace();
  });
}

test("the first open at a covered caret only exposes space when seeded with a word", async () => {
  await page.locator("#frame").evaluate((n) => (n.style.width = "663px"));
  await press("End");
  await press("Control+f");
  expect(await find().inputValue()).toBe("");
  await checkFindSpace();
  await press("Escape");
  await page.click("#view");
  await input().evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(25, 25));
  await press("Control+f");
  expect(await find().inputValue()).toBe("from");
  await checkFindSpace(33);
});

test("F3 and Shift+F3 navigate from the Find field without scrolling visible matches", async () => {
  await press("Control+f");
  await find().fill("query");
  await count("1 of 2");
  await press("F3");
  await count("2 of 2");
  await checkFindSpace();
  await press("Shift+F3");
  await count("1 of 2");
  await checkFindSpace();
});

const setRange = (start: number, end = start) =>
  input().evaluate(
    (node: HTMLTextAreaElement, range) => node.setSelectionRange(range[0], range[1]),
    [start, end],
  );
const editorFocused = () => input().evaluate((node) => document.activeElement === node);

for (const key of ["F3", "Shift+F3"]) {
  for (const seed of ["word", "selection", "empty"]) {
    test(key + " with Find closed seeds from " + seed + " and retains editor focus", async () => {
      // Orbit's widget begins 149px after the first glyph (x545 vs x396).
      await page.locator("#frame").evaluate((n) => (n.style.width = "661px"));
      if (seed === "empty") await press("End");
      else if (seed === "selection") await setRange(14, 21);
      else await setRange(15);
      await press(key);
      expect(await find().inputValue()).toBe(seed === "empty" ? "" : "Project");
      expect(await editorFocused()).toBe(true);
      await checkFindSpace(seed === "selection" ? 33 : 0);
      if (seed === "empty") {
        await count("No results");
        expect(await cursor()).toBe("1:42");
      } else {
        const starts = [...(await content()).matchAll(/project/gi)].map((m) => m.index);
        const match = key === "F3" ? 1 : starts.length - 1;
        await count(match + 1 + " of " + starts.length);
        expect(await input().evaluate((node: HTMLTextAreaElement) => node.selectionStart)).toBe(
          starts[match],
        );
        await press(key === "F3" ? "Shift+F3" : "F3");
        expect(await selection()).toBe("Project");
      }
    });
  }
  test(key + " reuses a previous query before a different selection and across tabs", async () => {
    await press("Control+f");
    await find().fill("query");
    await count("1 of 2");
    await press("Escape");
    await press(key);
    await count("2 of 2");
    expect(await editorFocused()).toBe(true);
    await press("Escape");
    await setRange(14, 21);
    await press(key);
    expect(await find().inputValue()).toBe("query");
    expect(await selection()).toBe("query");
    await count(key === "F3" ? "1 of 2" : "2 of 2");
    await press("Escape");
    await page.click("#project");
    await press(key);
    await count("No results");
    expect(await editorFocused()).toBe(true);
    expect(await find().inputValue()).toBe("query");
    expect(await cursor()).toBe("1:1");
    await press("Escape");
    await setRange(17, 24);
    await press("Control+f");
    expect(await find().inputValue()).toBe("Project");
    await press("Escape");
    await page.click("#search");
    await press("Control+Home");
    await press(key);
    expect(await find().inputValue()).toBe("Project");
    expect((await selection()).toLowerCase()).toBe("project");
  });
}

test("closed Find restores regex flags and waits for fresh worker matches", async () => {
  await press("Control+f");
  await find().fill("qu.ry");
  await regex().click();
  await count("1 of 2");
  await press("Escape");
  await press("F3");
  await count("2 of 2");
  expect(await selection()).toBe("query");
  expect(await editorFocused()).toBe(true);
  expect(await regex().getAttribute("aria-pressed")).toBe("true");
  await press("Escape");
  await press("Shift+F3");
  await count("1 of 2");
});

test("workspace flags initialize new groups and files, while queries, replacements and scope stay local", async () => {
  await page.goto(server.url.href + "?options");
  const a = page.locator("#a"),
    b = page.locator("#b");
  const flags = async (group: typeof a) =>
    group
      .locator(".we-find [aria-pressed]")
      .evaluateAll((nodes) =>
        nodes
          .filter((n) => n.getAttribute("aria-label") !== "Find in Selection")
          .map((n) => n.getAttribute("aria-pressed") === "true"),
      );
  const open = async (group: typeof a) => {
    await group.locator(".we-input").focus();
    await press("Control+Home");
    await press("Control+h");
    await group.getByRole("textbox", { name: "Replace" }).waitFor();
  };
  const changes = async () => JSON.parse((await page.locator("#changes").textContent())!);
  const all = [true, true, true, true];
  await open(a);
  expect(await flags(a)).toEqual([false, false, false, false]);
  await find().fill("ProbeAlpha");
  await replacement().fill("LocalReplacement");
  for (const key of ["c", "w", "r", "p"]) await press("Alt+" + key);
  expect(await flags(a)).toEqual(all);
  await press("Escape");
  await press("Control+a");
  await press("Control+h");
  expect(await flags(a)).toEqual(all);
  await press("Alt+l");
  expect(await inSelection().getAttribute("aria-pressed")).toBe("true");
  await page.click("#file");
  expect(await inSelection().getAttribute("aria-pressed")).toBe("false");
  expect(await find().inputValue()).toBe("ProbeAlpha");
  expect(await flags(a)).toEqual(all);
  await page.click("#file");
  await page.click("#split");
  expect(await b.locator(".we-find").count()).toBe(0);
  await open(b);
  expect(await flags(b)).toEqual(all);
  expect(await b.getByLabel("Find", { exact: true }).inputValue()).toBe("");
  expect(await b.getByRole("textbox", { name: "Replace" }).inputValue()).toBe("");
  expect(await b.getByLabel("Find in Selection").getAttribute("aria-pressed")).toBe("false");
  await b.getByLabel("Find", { exact: true }).fill("ProbeBeta");
  await b.getByLabel("Match case", { exact: true }).click();
  await b.getByLabel("Preserve Case").click();
  expect(await flags(b)).toEqual([false, true, true, false]);
  expect(await flags(a)).toEqual(all);
  await a.locator(".we-input").focus();
  await press("Escape");
  await open(a);
  expect(await flags(a)).toEqual(all);
  expect(await a.getByLabel("Find", { exact: true }).inputValue()).toBe("ProbeAlpha");
  await press("Alt+w");
  expect(await flags(a)).toEqual([true, false, true, true]);
  await page.click("#file");
  expect(await flags(a)).toEqual([false, false, true, false]);
  expect(await flags(b)).toEqual([false, true, true, false]);
  expect(await b.getByLabel("Find", { exact: true }).inputValue()).toBe("ProbeBeta");
  await page.click("#remount");
  expect(await find().count()).toBe(0);
  await open(a);
  expect(await flags(a)).toEqual([false, false, true, false]);
  expect(await find().inputValue()).toBe("");
  expect(await replacement().inputValue()).toBe("");
  expect(await changes()).toEqual([
    ["matchCase", true],
    ["whole", true],
    ["regex", true],
    ["preserveCase", true],
    ["matchCase", false],
    ["preserveCase", false],
    ["whole", false],
  ]);
});

test("a closed Find reads flags on file change and escapes a regex selection seed", async () => {
  await page.goto(server.url.href + "?options");
  await page.click("#split");
  await page.locator("#b .we-input").focus();
  await press("Control+f");
  await press("Alt+r");
  await press("Escape");
  await page.click("#file");
  await page.click("#file");
  await page.locator("#a .we-input").evaluate((n: HTMLTextAreaElement) => {
    const at = n.value.indexOf("./project");
    n.setSelectionRange(at, at + 9);
  });
  await press("F3");
  expect(await regex().getAttribute("aria-pressed")).toBe("true");
  expect(await find().inputValue()).toBe("\\./project");
  await count("1 of 1");
  expect(await page.locator("#changes").textContent()).toBe('[["regex",true]]');
});

test("group sessions retain closed Find through remounts without crossing into other groups", async () => {
  await page.goto(server.url.href + "#group");
  await page.reload();
  await input().waitFor();
  await press("Control+f");
  await find().fill("query");
  await press("Escape");
  await page.click("#project");
  await press("F3");
  expect(await find().inputValue()).toBe("query");
  await count("No results");
  await page.click("#view");
  expect(await find().count()).toBe(0);
  await press("F3");
  expect(await find().inputValue()).toBe("export");
  await page.click("#view");
  expect(await find().inputValue()).toBe("query");
  expect(await editorFocused()).toBe(true);
  await page.click("#search");
  await press("F3");
  await count("2 of 2");
});

test("group tabs share an open Find and consume the initial 33px exception only once", async () => {
  await page.locator("#frame").evaluate((n) => (n.style.width = "663px"));
  await setRange(24, 28);
  await press("Control+f");
  await checkFindSpace(33);
  await page.click("#project");
  await count("No results");
  expect(await find().inputValue()).toBe("from");
  expect(await editorFocused()).toBe(true);
  await checkFindSpace();
  await press("Escape");
  await setRange(17, 24);
  await press("Control+h");
  expect(await find().inputValue()).toBe("Project");
  await checkFindSpace();
  await press("Escape");
  await page.click("#search");
  expect(await find().count()).toBe(0);
  await press("Control+f");
  expect(await find().inputValue()).toBe("from");
  await checkFindSpace();
});

test("an unseeded multiline first open consumes the exception and prior queries survive multiline selections", async () => {
  await page.locator("#frame").evaluate((n) => (n.style.width = "663px"));
  await setRange(0, 43);
  await press("Control+f");
  expect(await find().inputValue()).toBe("");
  await checkFindSpace();
  await press("Escape");
  await setRange(24, 28);
  await press("Control+f");
  await checkFindSpace();
  await press("Escape");
  await setRange(0, 42);
  await press("Control+f");
  expect(await find().inputValue()).toBe("from");
  await checkFindSpace();
});

test("Find and Replace follow measured width caps and gutter overlap at split boundaries", async () => {
  await press("Control+f");
  await find().fill("query");
  for (const height of [33, 62]) {
    if (height === 62) await page.getByLabel("Toggle replace").click();
    for (const [width, expected] of [
      [274, 170],
      [327, 170],
      [328, 170],
      [328.03, 170],
      [329, 257],
      [330, 257],
      [377, 257],
      [378, 257],
      [379, 336],
      [380, 337],
      [382, 339],
      [447, 404],
      [448, 405],
      [462, 419],
      [500, 419],
      [800, 419],
    ]) {
      await page.locator("#frame").evaluate((n, size) => (n.style.width = size + "px"), width);
      const box = (await page.locator(".we-find").boundingBox())!;
      const pane = (await page.locator(".we-editor").boundingBox())!;
      expect([width, box.width, box.height]).toEqual([width, expected, height]);
      expect(pane.x + pane.width - box.x - box.width).toBe(width <= 462 ? 28 : 27);
      expect(await page.getByLabel("Find options").isVisible()).toBe(width <= 328.5);
      expect(await page.locator(".we-strip [role=status]").evaluate((n) => n.clientWidth > 1)).toBe(
        width > 447,
      );
      if (width === 274 || width === 382) {
        const code = (await rowAt(0).locator(".we-code").boundingBox())!;
        const digit = await rowAt(0)
          .locator(".we-number")
          .evaluate((n) => {
            const r = document.createRange();
            r.selectNodeContents(n);
            return r.getBoundingClientRect().right;
          });
        expect(box.x < digit).toBe(width === 382);
        expect(box.x - code.x).toBe(width === 382 ? -50 : 11);
      }
    }
  }
});

test("resized splits keep Find and Replace text visible and every control reachable", async () => {
  await press("Control+h");
  await find().fill("query");
  await replacement().fill("term");
  await count("1 of 2");
  const normal = await page.locator(".we-find").boundingBox();
  for (const width of [447, 380, 329, 328, 274, 270, 269, 210, 185, 184, 145, 98, 800]) {
    await page.locator("#frame").evaluate((n, size) => (n.style.width = size + "px"), width);
    const layout = await page.locator(".we-find").evaluate((widget) => {
      const box = widget.getBoundingClientRect();
      const controls = [...widget.querySelectorAll<HTMLElement>("input,button")].filter(
        (n) => n.getClientRects().length,
      );
      return {
        overflow: widget.scrollWidth - widget.clientWidth,
        clipped: controls
          .filter((n) => {
            const r = n.getBoundingClientRect();
            return (
              r.width < 20 ||
              r.left < box.left ||
              r.right > box.right ||
              r.top < box.top ||
              r.bottom > box.bottom ||
              (n instanceof HTMLInputElement && n.scrollWidth > n.clientWidth) ||
              !n.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
            );
          })
          .map((n) => n.ariaLabel || n.title),
      };
    });
    expect({ width, ...layout }).toEqual({ width, overflow: 0, clipped: [] });
    if (width === 274) {
      const more = page.getByRole("button", { name: "Find options" });
      await more.focus();
      await press("Enter");
      expect(await more.getAttribute("aria-expanded")).toBe("true");
      expect(
        await page
          .getByRole("button", { name: "Match case", exact: true })
          .evaluate((n) => n === document.activeElement),
      ).toBe(true);
      expect(await inSelection().isVisible()).toBe(true);
      expect(await regex().isVisible()).toBe(true);
      await page.getByRole("button", { name: "Match case", exact: true }).click();
      await press("Escape");
      expect(await more.getAttribute("aria-expanded")).toBe("false");
      expect(await more.evaluate((n) => n === document.activeElement)).toBe(true);
      expect(await more.getAttribute("data-active")).toBe("true");
      await page.getByLabel("Next match").click();
      await count("2 of 2");
      await page.getByRole("button", { name: "Replace", exact: true }).click();
      expect(await content()).toContain("term.trim()");
    }
  }
  expect(await page.locator(".we-find").boundingBox()).toEqual(normal);
  expect(await find().inputValue()).toBe("query");
  await press("Escape");
  await press("Control+z");
  expect(await content()).toContain("query.trim()");
});

test("Find lets the user scroll the gap in and out on a single line", async () => {
  await openReplace("left" + " ".repeat(60) + "target");
  expect(await find().inputValue()).toBe("");
  await find().fill("left");
  await checkFindSpace();
  await find().fill("target");
  expect(await selection()).toBe("target");
  const gap = await checkFindSpace();
  expect(gap).toBe(62);
  const area = (await input().boundingBox())!;
  await page.mouse.move(area.x + 10, area.y + 120);
  for (const delta of [-gap, gap]) {
    await page.mouse.wheel(0, delta);
    await page.waitForFunction(
      (y) => document.querySelector(".we-code")!.getBoundingClientRect().y === y,
      area.y + (delta < 0 ? gap : 0),
    );
    await checkFindSpace(delta < 0 ? gap : 0);
  }
  await press("Escape");
  expect((await rowAt(0).boundingBox())!.y).toBe(area.y);
});

test("expanding Replace preserves a hit that was visible under the shorter Find widget", async () => {
  await press("Control+Home");
  await press("Control+f");
  await find().fill("string");
  expect(await selection()).toBe("string");
  await checkFindSpace();
  await page.getByLabel("Toggle replace").click();
  await checkFindSpace();
  const bar = (await page.locator(".we-find").boundingBox())!;
  expect((await page.locator(".we-current").boundingBox())!.y).toBeLessThan(bar.y + bar.height);
});

test("Find, Replace and validation preserve the first row and pointer hits across measured height changes", async () => {
  const origin = (await rowAt(0).boundingBox())!.y;
  const height = (await input().boundingBox())!.height;
  await press("Control+f");
  const findHeight = await checkFindSpace();
  await input().dblclick({ position: { x: 14, y: 9 } });
  expect((await selection()).trim()).toBe("import");
  await page.getByLabel("Toggle replace").click();
  const expanded = await checkFindSpace();
  expect(expanded).toBeGreaterThan(findHeight);
  await rowAt(2).locator(".we-number").click();
  expect(await selection()).toBe(
    "export function searchProjects(projects: Project[], query: string) {\n",
  );
  await regex().click();
  await find().fill("(");
  await page.getByRole("alert").waitFor();
  expect(await checkFindSpace()).toBeGreaterThan(expanded);
  await find().fill("import");
  await count("1 of 1");
  expect(await checkFindSpace()).toBe(expanded);
  await page.getByLabel("Toggle replace").click();
  expect(await checkFindSpace()).toBe(findHeight);
  await press("Escape");
  expect((await rowAt(0).boundingBox())!.y).toBe(origin);
  expect((await input().boundingBox())!.height).toBe(height);
  expect(await selection()).toBe("import");
  await press("Control+g");
  expect((await rowAt(0).boundingBox())!.y).toBe(origin);
});

test("Find offsets wrapped text, pointer hits and the following gutter together after resize", async () => {
  await page.click("#notes");
  await press("Control+a");
  const long = "word ".repeat(65) + "marker";
  await page.keyboard.insertText(long + "\nnext row");
  await press("Control+Home");
  await page.click("#wrap");
  await page.click("#find");
  await checkFindSpace();
  await page.getByLabel("Toggle replace").click();
  await page.locator("#frame").evaluate((n) => {
    n.style.width = "475px";
    n.style.height = "230px";
  });
  await page.waitForFunction(() => {
    const area = document.querySelector(".we-input")!;
    return (
      area.clientHeight === 230 && document.querySelector(".we-source")!.clientWidth === area.clientWidth
    );
  });
  const gap = await checkFindSpace();
  await input().evaluate((n) => (n.scrollTop = 0));
  await page.waitForFunction(
    () =>
      document.querySelector(".we-code")!.getBoundingClientRect().y ===
      document.querySelector(".we-input")!.getBoundingClientRect().y +
        document.querySelector(".we-find")!.getBoundingClientRect().height,
  );
  await checkFindSpace(gap);
  const line = (await rowAt(0).boundingBox())!;
  const next = (await rowAt(1).locator(".we-number").boundingBox())!;
  expect(line.height).toBeGreaterThan(18);
  expect(next.y).toBe(line.y + line.height);
  await input().dblclick({ position: { x: 13, y: gap + 18 + 9 } });
  expect((await selection()).trim()).toBe("word");
  expect(await input().evaluate((n: HTMLTextAreaElement) => n.selectionStart)).toBeGreaterThan(35);
  await input().dblclick({ position: { x: 13, y: gap + line.height + 9 } });
  expect((await selection()).trim()).toBe("next");
  await press("Escape");
  expect((await rowAt(1).locator(".we-number").boundingBox())!.y).toBe(next.y - gap);
  expect((await input().boundingBox())!.height).toBe(230);
});

test("selecting wrapped text keeps every painted character in place", async () => {
  await page.click("#notes");
  await press("Control+a");
  await page.keyboard.insertText("word ".repeat(65) + "\n" + "next    row ".repeat(30));
  await page.click("#wrap");
  await input().focus();
  await press("Control+Home");
  const painted = () =>
    page.locator(".we-code").evaluateAll((codes) =>
      codes.map((code) => {
        const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
        const range = document.createRange();
        const lefts: number[] = [],
          tops: number[] = [];
        for (let n = walker.nextNode(); n; n = walker.nextNode())
          for (let i = 0; i < n.textContent!.length; i++) {
            range.setStart(n, i);
            range.setEnd(n, i + 1);
            const box = range.getBoundingClientRect();
            lefts.push(box.left);
            tops.push(Math.round(box.top));
          }
        return { text: code.textContent, lefts, tops };
      }),
    );
  await page.locator(".we-sel").waitFor({ state: "detached" });
  // Typing the long line scrolled sideways, and the code layer drops that offset a frame after wrap turns on.
  await page.waitForFunction(
    () => parseFloat(document.querySelector<HTMLElement>(".we-code")!.style.left) === 0,
  );
  const before = await painted();
  expect(new Set(before[0].tops).size).toBeGreaterThan(1);
  await press("Control+a");
  await page.locator(".we-ws").first().waitFor();
  const after = await painted();
  expect(after.map((r) => [r.text, r.tops])).toEqual(before.map((r) => [r.text, r.tops]));
  // Span edges snap to 1/64px, so columns may differ by a fraction.
  const shift = after.flatMap((r, i) => r.lefts.map((x, j) => Math.abs(x - before[i].lefts[j])));
  expect(Math.max(...shift)).toBeLessThan(0.5);
});

test("Find preserves scrolled text, horizontal offset and saved views across open, resize and close", async () => {
  await page.click("#long");
  await page.click("#reveal");
  const row = rowAt(409);
  await row.waitFor();
  const readScroll = () => input().evaluate((n) => [n.scrollTop, n.scrollLeft]);
  await input().evaluate((n) => {
    n.scrollLeft = 85;
  });
  await page.waitForFunction(
    () => document.querySelector<HTMLElement>('[data-row="409"] .we-code')?.style.left === "-85px",
  );
  const [top, left] = await readScroll();
  const before = await row.locator(".we-code").boundingBox();
  await press("Control+f");
  for (const expanded of [false, true]) {
    expect(await page.getByLabel("Toggle replace").getAttribute("aria-expanded")).toBe(String(expanded));
    const bar = (await page.locator(".we-find").boundingBox())!;
    expect(await readScroll()).toEqual([top + Math.ceil(bar.height), left]);
    expect(await row.locator(".we-code").boundingBox()).toEqual(before);
    expect(await selection()).toBe("sample409");
    await page.getByLabel("Toggle replace").click();
  }
  await press("Escape");
  expect(await readScroll()).toEqual([top, left]);
  await press("Control+h");
  await page.click("#view");
  await page.click("#view");
  await row.waitFor();
  expect(await readScroll()).toEqual([top, left]);
  expect(await row.locator(".we-code").boundingBox()).toEqual(before);
});

test("scrolling ends at the last line, with and without Find or wrapping", async () => {
  const overflow = () => input().evaluate((n) => n.scrollHeight - n.clientHeight);
  const gapBelow = () =>
    input().evaluate((n) => {
      const rows = document.querySelectorAll(".we-row");
      return Math.round(
        n.getBoundingClientRect().top +
          n.clientHeight -
          rows[rows.length - 1]!.getBoundingClientRect().bottom,
      );
    });
  const toEnd = async () => {
    await input().evaluate((n) => (n.scrollTop = n.scrollHeight));
    await rowAt(499).waitFor();
  };
  expect(await overflow()).toBe(0);
  await page.click("#find");
  const first = (await rowAt(0).boundingBox())!.y;
  await input().evaluate((n) => (n.scrollTop = n.scrollHeight));
  expect((await rowAt(0).boundingBox())!.y).toBe(first);
  await press("Escape");
  expect(await overflow()).toBe(0);

  await page.click("#long");
  await toEnd();
  expect(await gapBelow()).toBe(0);
  await page.click("#find");
  await toEnd();
  expect(await gapBelow()).toBe(0);
  await press("Escape");
  await page.click("#wrap");
  await toEnd();
  await page.waitForFunction(() => {
    const area = document.querySelector(".we-input")!;
    const last = document.querySelector('[data-row="499"]')!.getBoundingClientRect().bottom;
    return Math.abs(area.getBoundingClientRect().top + area.clientHeight - last) < 1;
  });
});

test("the last line stays anchored and scrolling back to the top reveals Find space", async () => {
  await page.click("#long");
  await input().evaluate((n) => {
    n.scrollTop = n.scrollHeight;
  });
  const last = rowAt(499);
  await last.waitFor();
  const y = (await last.boundingBox())!.y;
  await page.click("#find");
  expect((await last.boundingBox())!.y).toBe(y);
  await page.getByLabel("Toggle replace").click();
  expect((await last.boundingBox())!.y).toBe(y);
  await input().evaluate((n) => {
    n.scrollTop = 0;
  });
  await rowAt(0).waitFor();
  await checkFindSpace(62);
  await press("Escape");
  expect(await input().evaluate((n) => n.scrollTop)).toBe(0);
});
async function openReplace(text: string, start = 0, end = start) {
  await page.click("#notes");
  await input().focus();
  await press("Control+a");
  await page.keyboard.insertText(text);
  await press("Control+Home");
  if (end > start)
    await input().evaluate(
      (node: HTMLTextAreaElement, range) => node.setSelectionRange(range[0], range[1]),
      [start, end],
    );
  await press("Control+h");
  await find().waitFor();
}

test("selection tint spans the viewport on every scoped row including blank lines, stopping at column one", async () => {
  const text = "outside\nalpha\n\n\nomega\noutside";
  await openReplace(text, text.indexOf("alpha") + 2, text.lastIndexOf("outside"));
  await press("Alt+l");
  await find().fill("alpha");
  await count("1 of 1");
  expect(await scopeLines()).toEqual(["alpha", "", "", "omega"]);
  const source = await page.locator(".we-source").boundingBox();
  const rows = await scopedRows().evaluateAll((nodes) =>
    nodes.map((node) => {
      const { x, width, height } = node.getBoundingClientRect();
      return { x, width, height, tint: getComputedStyle(node).backgroundImage };
    }),
  );
  for (const row of rows) {
    expect(row.x).toBe(source!.x);
    expect(row.width).toBe(source!.width);
    expect(row.height).toBe(18);
    expect(row.tint).toContain("rgba(255, 255, 255, 0.075)");
  }
  await find().fill("outside");
  await count("No results");
  await press("Alt+l");
  expect(await scopedRows().count()).toBe(0);
  expect(await page.locator(".we-hit").count()).toBe(2);
});

test("all Find options use the same Alt shortcuts from Find, Replace and the editor", async () => {
  await openReplace("cat Cat scatter");
  await find().fill("cat");
  for (const target of [find(), replacement(), input()]) {
    await target.focus();
    for (const [key, name] of [
      ["c", "Match case"],
      ["w", "Match whole word"],
      ["l", "Find in Selection"],
      ["p", "Preserve Case"],
      ["r", "Use Regular Expression"],
    ]) {
      const option = page.getByRole("button", { name, exact: true });
      expect(await option.getAttribute("aria-keyshortcuts")).toBe("Alt+" + key.toUpperCase());
      await press("Alt+" + key);
      expect(await option.getAttribute("aria-pressed")).toBe("true");
      await count(key === "l" ? "1 of 1" : key === "w" || key === "c" ? "1 of 2" : "1 of 3");
      await press("Alt+" + key);
      expect(await option.getAttribute("aria-pressed")).toBe("false");
      await count("1 of 3");
      expect(await target.evaluate((node) => node === document.activeElement)).toBe(true);
    }
  }
});

test("AltGr, Ctrl+Alt and composing input bypass all five Find toggles", async () => {
  await openReplace("cat Cat scatter");
  await find().fill("cat");
  for (const target of [find(), replacement(), input()]) {
    await target.focus();
    const intercepted = await target.evaluate((node) => {
      const blocked: string[] = [];
      for (const key of "cwrlp") {
        for (const modifiers of [
          { modifierAltGraph: true },
          { ctrlKey: true },
          { isComposing: true },
          { shiftKey: true },
          { metaKey: true },
        ]) {
          const event = new KeyboardEvent("keydown", {
            key,
            altKey: true,
            bubbles: true,
            cancelable: true,
            ...modifiers,
          });
          if (!node.dispatchEvent(event)) blocked.push(key + JSON.stringify(modifiers));
        }
      }
      return blocked;
    });
    expect(intercepted).toEqual([]);
    expect(await page.locator('.we-find [aria-pressed="true"]').count()).toBe(0);
  }
  await press("Control+End");
  await page.keyboard.down("Control");
  await page.keyboard.down("Alt");
  await page.keyboard.insertText("ł€");
  await page.keyboard.up("Alt");
  await page.keyboard.up("Control");
  expect(await content()).toBe("cat Cat scatterł€");
});

test("selection columns constrain literal search, navigation, growing edits, undo and clearing scope", async () => {
  const original = "cat cat cat cat";
  await openReplace(original, 4, 11);
  await press("Alt+l");
  expect(await inSelection().getAttribute("aria-pressed")).toBe("true");
  await find().fill("cat");
  await count("1 of 2");
  expect(await cursor()).toBe("1:8");
  await press("Shift+Enter");
  expect(await cursor()).toBe("1:12");
  await press("Enter");
  expect(await cursor()).toBe("1:8");
  await replacement().fill("kitten");
  await press("Control+Enter");
  expect(await content()).toBe("cat kitten kitten cat");
  expect(await scopeLines()).toEqual(["cat kitten kitten cat"]);
  await count("No results");
  await find().fill("kitten kitten");
  await count("1 of 1");
  await find().fill("cat");
  await input().focus();
  await press("Control+z");
  expect(await content()).toBe(original);
  expect(await page.locator(".we-hit").count()).toBe(2);
  await inSelection().click();
  expect(await page.locator(".we-hit").count()).toBe(4);
  await press("Escape");
  await press("Control+f");
  expect(await inSelection().getAttribute("aria-pressed")).toBe("false");
});

test("multiline scope includes touched lines, excludes a column-one end and keeps capture offsets", async () => {
  const original = "row0\nrow1\nrow2\nrow3";
  await openReplace(original, 7, 15);
  await inSelection().click();
  expect(await scopeLines()).toEqual(["row1", "row2"]);
  await regex().click();
  await find().fill("^row(?<id>\\d)$");
  await count("1 of 2");
  await replacement().fill("item-$<id>");
  await press("Control+Enter");
  expect(await content()).toBe("row0\nitem-1\nitem-2\nrow3");
  await press("Escape");
  await press("Control+z");
  expect(await content()).toBe(original);
});

test("selection clips anchors, lookaround and greedy matches, even after deleting every selected character", async () => {
  await openReplace("abcabcabc", 3, 6);
  await inSelection().click();
  await regex().click();
  await find().fill("(?<=c)abc");
  await count("No results");
  await find().fill("^(.+)$");
  await count("1 of 1");
  expect(await selection()).toBe("abc");
  await replacement().press("Control+Enter");
  await count("No results");
  expect(await content()).toBe("abcabc");
  expect(await inSelection().getAttribute("aria-pressed")).toBe("true");
  await find().fill("^$");
  await count("1 of 1");
  await replacement().fill("!");
  await press("Control+Enter");
  expect(await content()).toBe("abc!abc");
  await press("Escape");
  await press("Control+z");
  await press("Control+z");
  expect(await content()).toBe("abcabcabc");
});

test("preserve case uses the spelling of each literal match, including segmented names", async () => {
  const original = "FOO Foo foo fOo";
  await openReplace(original);
  expect(await inSelection().isDisabled()).toBe(true);
  await find().fill("foo");
  await replacement().fill("newName");
  await press("Alt+p");
  expect(await preserveCase().getAttribute("aria-pressed")).toBe("true");
  await press("Control+Enter");
  expect(await content()).toBe("NEWNAME NewName newname newName");
  await press("Escape");
  await press("Control+z");
  expect(await content()).toBe(original);
  await openReplace("FOO-Bar foo-BAR FOO_bar Foo_BAR");
  await regex().click();
  expect(await preserveCase().getAttribute("aria-pressed")).toBe("true");
  await find().fill("foo-bar");
  await count("1 of 2");
  await replacement().fill("type-name");
  await press("Control+Enter");
  await count("No results");
  await find().fill("foo_bar");
  await count("1 of 2");
  await replacement().fill("type_name");
  await press("Control+Enter");
  expect(await content()).toBe("TYPE-Name type-NAME TYPE_name Type_NAME");
});

test("capture case directives chain, reset per capture, and stay literal outside regex mode", async () => {
  const original = "hELLo-WORLD";
  await openReplace(original);
  await regex().click();
  await find().fill("(?<word>\\w+)-(\\w+)");
  await count("1 of 1");
  await replacement().fill("\\u\\L$1 \\l$2 \\U$<word> \\L$0 $1 \\\\u$2 \\u\\u$1");
  await press("Alt+p");
  await press("Enter");
  expect(await content()).toBe("Hello wORLD HELLO hello-world hELLo \\uWORLD HELLo");
  await press("Escape");
  await press("Control+z");
  expect(await content()).toBe(original);
  await press("Control+h");
  expect(await regex().getAttribute("aria-pressed")).toBe("true");
  await regex().click();
  await preserveCase().click();
  await find().fill(original);
  await replacement().fill("\\U$1");
  await press("Control+Enter");
  expect(await content()).toBe("\\U$1");
});

test("ordinary regex stays on each line and explicit newline or non-word searches cross lines", async () => {
  await openReplace("ab c;\nd e;\nf");
  await regex().click();
  await find().fill("\\s+");
  await count("1 of 2");
  expect(await selection()).toBe(" ");
  await find().fill("[^;]+");
  await count("2 of 3");
  expect(await selection()).toBe("d e");
  await find().fill("(c;)\\n(d)");
  await count("1 of 1");
  expect(await selection()).toBe("c;\nd");
  await find().fill("(c;)\\W(d)");
  await page.locator('.we-strip [aria-busy="false"]').waitFor();
  expect(await selection()).toBe("c;\nd");
  await replacement().fill("$1\\n\\U$2");
  await press("Control+Enter");
  expect(await content()).toBe("ab c;\nD e;\nf");
});

test("literal default, invalid expression disables edits, then literal replacement and undo", async () => {
  const original = "(x) (y)";
  await openReplace(original);
  expect(await regex().getAttribute("aria-pressed")).toBe("false");
  await find().fill("(");
  expect(await selection()).toBe("(");
  await press("Alt+r");
  await page.getByRole("alert").getByText("Invalid regular expression").waitFor();
  expect(await find().getAttribute("aria-invalid")).toBe("true");
  expect(await page.getByLabel("Replace all").isDisabled()).toBe(true);
  await replacement().fill("$1");
  await press("Control+Enter");
  expect(await content()).toBe(original);
  await regex().click();
  expect(await page.getByRole("alert").count()).toBe(0);
  await replacement().press("Control+Enter");
  expect(await content()).toBe("$1x) $1y)");
  await press("Escape");
  await press("Control+z");
  expect(await content()).toBe(original);
});

test("captures from the original text, replace one, replace all and undo each change", async () => {
  const original = "#alpha-7 #beta-42 #gamma";
  await openReplace(original);
  await regex().click();
  await find().fill("(?<=#)(?<name>[a-z]+)(?:-(\\d+))?");
  await count("1 of 3");
  await replacement().fill("$2:$<name>");
  await press("Enter");
  await count("1 of 2");
  expect(await selection()).toBe("beta-42");
  expect(await content()).toBe("#7:alpha #beta-42 #gamma");
  await replacement().fill("$1=$2 ($0) $$ $&\\n");
  await press("Control+Enter");
  expect(await content()).toBe("#7:alpha #beta=42 (beta-42) $ beta-42\n #gamma= (gamma) $ gamma\n");
  await press("Escape");
  await press("Control+z");
  expect(await content()).toBe("#7:alpha #beta-42 #gamma");
  await press("Control+z");
  expect(await content()).toBe(original);
});

test("whole word and case flags apply to every regex alternative", async () => {
  await openReplace("cat scatter Cat dog doghouse");
  await regex().click();
  await find().fill("cat|dog");
  await count("1 of 5");
  await page.getByLabel("Match whole word").click();
  await count("1 of 3");
  await page.getByLabel("Match case").click();
  await count("1 of 2");
  await replacement().fill("$0!");
  await press("Control+Enter");
  expect(await content()).toBe("cat! scatter Cat dog! doghouse");
});

test("zero-width matches navigate empty lines and EOF, then insert once per boundary", async () => {
  await openReplace("😀\n\n");
  await regex().click();
  await find().fill("^");
  await count("1 of 3");
  expect(await page.locator(".we-zero").count()).toBe(3);
  expect(
    await page
      .locator(".we-zero")
      .evaluateAll((nodes) =>
        nodes.every((node) => parseFloat(getComputedStyle(node, "::before").height) > 10),
      ),
  ).toBe(true);
  await press("Enter");
  expect(await cursor()).toBe("2:1");
  await press("Enter");
  expect(await cursor()).toBe("3:1");
  await press("Enter");
  expect(await cursor()).toBe("1:1");
  await find().fill("(?:)");
  await count("1 of 4");
  await replacement().fill("|");
  await press("Control+Enter");
  expect(await content()).toBe("|😀|\n|\n|");
  await press("Escape");
  await press("Control+z");
  expect(await content()).toBe("😀\n\n");
});

test("a single lookahead replacement advances past the original boundary", async () => {
  await openReplace("aa");
  await regex().click();
  await find().fill("(?=a)");
  await count("1 of 2");
  await replacement().fill("_");
  await press("Enter");
  await count("2 of 2");
  expect(await cursor()).toBe("1:3");
  await press("Enter");
  expect(await content()).toBe("_a_a");
});

test("slow regex work is cancellable, times out and leaves search usable", async () => {
  const original = "a".repeat(90) + "!";
  await openReplace(original);
  await regex().click();
  await find().fill("(a+)+$");
  await find().fill("!");
  await count("1 of 1");
  expect(await selection()).toBe("!");
  await find().fill("(a+)+$");
  await replacement().fill("bad");
  await press("Control+Enter");
  await page.getByRole("alert").getByText("Regular expression timed out").waitFor();
  expect(await content()).toBe(original);
  await find().fill("a+");
  await count("1 of 1");
  expect(await selection()).toBe("a".repeat(90));
});

// Hold real worker requests so even a fast machine sees multiple keystrokes
// during the same pending search. Releasing resumes normal worker execution.
async function holdRegex() {
  await page.evaluate(() => {
    const original = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (message) {
      if (!message.query) return original.call(this, message);
      window.addEventListener("release-regex", () => original.call(this, message), { once: true });
    };
    window.addEventListener(
      "release-regex",
      () => {
        Worker.prototype.postMessage = original;
      },
      { once: true },
    );
  });
}
async function releaseRegex() {
  await page.evaluate(() => window.dispatchEvent(new Event("release-regex")));
  await page.locator('.we-strip [aria-busy="false"]').waitFor();
}

test("successive typing keeps regex counts and repositions unaffected highlights until refreshed", async () => {
  await openReplace("cat cat cat");
  await regex().click();
  await find().fill("c.t");
  await count("1 of 3");
  await holdRegex();
  await input().focus();
  await press("Control+Home");
  await press("Control+ArrowRight");
  await count("1 of 3");
  for (const key of ["x", "y", "z"]) {
    await type(key);
    expect(await page.locator('.we-strip [aria-busy="true"]').innerText()).toBe("1 of 3");
    expect(await page.locator(".we-hit").allTextContents()).toEqual(["cat", "cat", "cat"]);
  }
  await press("Control+End");
  await type(" cat");
  expect(await page.locator(".we-hit").allTextContents()).toEqual(["cat", "cat", "cat"]);
  await releaseRegex();
  await count("4 of 4");
  expect(await page.locator(".we-hit").count()).toBe(4);
});

test("three queued replacements preserve a later sibling selection in both directions", async () => {
  for (const dir of ["forward", "backward"] as const) {
    await page.goto(server.url.href + "?options");
    const text = "n1 n22 n333 marker";
    await input().focus();
    await press("Control+a");
    await page.keyboard.insertText(text);
    await page.click("#split");
    const left = input().first(),
      right = input().nth(1);
    await right.evaluate(
      (node: HTMLTextAreaElement, direction) =>
        node.setSelectionRange(node.value.indexOf("marker"), node.value.length, direction),
      dir,
    );
    await left.focus();
    await press("Control+Home");
    await press("Control+h");
    await regex().click();
    await find().fill("n(\\d+)");
    await count("1 of 3");
    await replacement().fill("number-$1");
    await holdRegex();
    for (let i = 0; i < 3; i++) await press("Enter");
    expect(await left.inputValue()).toBe("number-1 n22 n333 marker");
    await releaseRegex();
    await count("No results");
    const check = async () => {
      expect(
        await right.evaluate((node: HTMLTextAreaElement) => [
          node.value.slice(node.selectionStart, node.selectionEnd),
          node.selectionDirection,
        ]),
      ).toEqual(["marker", dir]);
    };
    expect(await left.inputValue()).toBe("number-1 number-22 number-333 marker");
    await check();
    await press("Escape");
    for (const key of ["z", "z", "z", "y", "y", "y"]) {
      await press("Control+" + key);
      await check();
    }
  }
});

test("a passive split follows two inputs and two undo commands in one host callback", async () => {
  await page.goto(server.url.href + "?options");
  await page.click("#split");
  const left = input().first(),
    right = input().nth(1);
  await right.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(7, 11, "backward"));
  await left.focus();
  await left.evaluate((node: HTMLTextAreaElement) => {
    node.setSelectionRange(0, 0);
    for (const data of ["abc", "de"]) {
      const options = { bubbles: true, inputType: "insertFromPaste", data };
      node.dispatchEvent(new InputEvent("beforeinput", options));
      node.setRangeText(data, node.selectionStart, node.selectionEnd, "end");
      node.dispatchEvent(new InputEvent("input", options));
    }
  });
  expect(await right.inputValue()).toStartWith("abcdeimport type");
  expect(
    await right.evaluate((node: HTMLTextAreaElement) => [
      node.selectionStart,
      node.selectionEnd,
      node.selectionDirection,
    ]),
  ).toEqual([12, 16, "backward"]);
  await page.click("#undo-twice");
  expect(await right.inputValue()).toStartWith("import type");
  expect(
    await right.evaluate((node: HTMLTextAreaElement) => [
      node.selectionStart,
      node.selectionEnd,
      node.selectionDirection,
    ]),
  ).toEqual([7, 11, "backward"]);
});

test("rapid regex Enter presses wait for fresh captures, each with independent undo", async () => {
  await openReplace("n1 n22 n333");
  await regex().click();
  await find().fill("n(\\d+)");
  await count("1 of 3");
  await replacement().fill("number-$1");
  await holdRegex();
  await press("Enter");
  await press("Enter");
  await press("Enter");
  expect(await content()).toBe("number-1 n22 n333");
  expect(await page.getByRole("button", { name: "Replace", exact: true }).isEnabled()).toBe(true);
  await releaseRegex();
  await count("No results");
  expect(await content()).toBe("number-1 number-22 number-333");
  await press("Escape");
  for (const expected of ["number-1 number-22 n333", "number-1 n22 n333", "n1 n22 n333"]) {
    await press("Control+z");
    expect(await content()).toBe(expected);
  }
});

test("rapid scoped replacements grow the range without touching adjacent hits", async () => {
  await openReplace("a1 a2 a3 a4", 3, 8);
  await inSelection().click();
  await regex().click();
  await find().fill("a(\\d)");
  await count("1 of 2");
  await replacement().fill("value-$1");
  await holdRegex();
  await press("Enter");
  await press("Enter");
  await press("Enter");
  expect(await content()).toBe("a1 value-2 a3 a4");
  await releaseRegex();
  await count("No results");
  expect(await content()).toBe("a1 value-2 value-3 a4");
  // Read the exact bounds through a scoped match, independently of row tint.
  await find().fill("^.*$");
  await count("1 of 1");
  expect(await selection()).toBe("value-2 value-3");
  await input().focus();
  await press("Control+Home");
  await type("before ");
  await page.locator('.we-strip [aria-busy="false"]').waitFor();
  expect(await page.locator(".we-hit").allTextContents()).toEqual(["value-2 value-3"]);
  await press("Control+z");
  await press("Control+z");
  await press("Control+z");
  expect(await content()).toBe("a1 a2 a3 a4");
  await page.locator('.we-strip [aria-busy="false"]').waitFor();
  // The restored selection splits the painted hit at its edge.
  expect((await page.locator(".we-hit").allTextContents()).join("")).toBe("a2 a3");
});

test("rapid replacement respects changed lookbehind, then drops queued commands on query changes", async () => {
  await openReplace("aaa aaa");
  await regex().click();
  await find().fill("(?<=a)a");
  await count("1 of 4");
  await replacement().fill("XYZ");
  await holdRegex();
  await press("Enter");
  await page.getByRole("button", { name: "Replace", exact: true }).click();
  await releaseRegex();
  await count("No results");
  expect(await content()).toBe("aXYZa aXYZa");
  await find().fill("XYZ");
  await count("1 of 2");
  await replacement().fill("-");
  await holdRegex();
  await press("Enter");
  await press("Control+Enter");
  await find().fill("a");
  await releaseRegex();
  expect(await content()).toBe("a-a aXYZa");
});

test("editing the document cancels outstanding replacements and refreshes zero-width markers", async () => {
  await openReplace("abc");
  await regex().click();
  await find().fill("(?:)");
  await count("1 of 4");
  await replacement().fill("+");
  await holdRegex();
  await press("Enter");
  await press("Control+Enter");
  await input().focus();
  await press("Control+End");
  await press("Backspace");
  await press("Backspace");
  expect(await content()).toBe("+a");
  await releaseRegex();
  expect(await content()).toBe("+a");
  expect(await page.locator(".we-zero").count()).toBe(3);
});

test("indentation label, Tab and undo agree on spaces and tabs", async () => {
  expect(detectIndentation("plain text").label).toBe("4 spaces");
  expect(detectIndentation("", "compose.yaml").label).toBe("2 spaces");
  expect(detectIndentation("", "docs/plan.prompt.md").label).toBe("2 spaces");
  expect(detectIndentation("a\n    b", "file.yml").label).toBe("4 spaces");
  expect(detectIndentation("        a\n    b\nc").label).toBe("4 spaces");
  for (const [file, unit, label] of [
    ["tabs", "\t", "Tab Size: 4"],
    ["four", "    ", "4 spaces"],
    ["search", "  ", "2 spaces"],
  ]) {
    await page.click("#" + file);
    const text = "top\n" + unit + "one\n" + unit.repeat(2) + "two\n";
    expect(detectIndentation(text.replaceAll("\n", "\r\n"))).toEqual({
      unit,
      label,
      tabSize: unit === "\t" ? 4 : unit.length,
    });
    expect(await page.locator("#indentation").innerText()).toBe(label);
    await press("Control+a");
    await page.keyboard.insertText(text);
    await press("Tab");
    expect(await content()).toBe(text + unit);
    await press("Control+z");
    expect(await content()).toBe(text);
  }
});
test("indentation survives pasted text, view changes and saves, then redetects on reopen", async () => {
  await page.click("#notes");
  await press("Control+a");
  await page.keyboard.insertText("top\n\tone\n\ttwo\n");
  await press("Tab");
  expect(await content()).toEndWith("\n    ");
  expect(await page.locator("#indentation").innerText()).toBe("4 spaces");
  await page.click("#four");
  const text = "block\n  one\n    two\n  three\n";
  await press("Control+a");
  await page.keyboard.insertText(text);
  await page.click("#persist");
  await page.click("#notes");
  await page.click("#four");
  await page.click("#view");
  expect(await page.locator("#indentation").innerText()).toBe("4 spaces");
  await press("Control+End");
  await press("Tab");
  expect(await content()).toBe(text + "    ");
  await page.click("#close");
  await page.click("#four");
  expect(await page.locator("#indentation").innerText()).toBe("2 spaces");
  await press("Control+End");
  await press("Tab");
  expect(await content()).toBe(text + "  ");
});
test("no asset or runtime failures", () => expect(problems).toEqual([]));
