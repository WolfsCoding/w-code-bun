import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, mkdir, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Database } from "bun:sqlite";
import { chromium, type Page } from "playwright";
import { fixture } from "./fixture";
import { choose } from "./ui";
import { startHost } from "../packages/host";
import type { RecentProject } from "../packages/protocol";

// Shared with the live W Code reference capture, so ranking is compared on identical paths.
export const quickOpenFiles: Record<string, string> = {
  ".gitignore": "node_modules\ndist\n*.local.ts\n",
  "README.md": "# Orbit\n",
  "tsconfig.json": "{}\n",
  "docs/searching.md": "# Searching\n",
  "src/searchIndex.ts": "export const index = new Map<string, string[]>();\n",
  "src/config.local.ts": "export const token = '';\n",
  "src/components/SearchBar.tsx": "export function SearchBar() {\n  return null;\n}\n",
  "src/components/ProjectCard.tsx": "export function ProjectCard() {\n  return null;\n}\n",
  "src/utils/strings.ts": "export const trim = (s: string) => s.trim();\n",
  "src/utils/searchHelpers.ts": "export const normalize = (s: string) => s.toLowerCase();\n",
  "test/search.test.ts": "import { searchProjects } from '../src/search';\n",
  "dist/search.js": "export {};\n",
  "node_modules/left-pad/index.js": "module.exports = {};\n",
};
// The thread's open editors in tab order, and W Code's rows for each query, captured in
// .port/shots/navigation/quick-open/reference/results.json. "|" starts "file results".
export const quickOpenRecent = ["src/project.ts", "src/utils/strings.ts", "README.md", "src/search.ts"];
export const quickOpenCases: [query: string, rows: string[]][] = [
  ["", ["project.ts", "strings.ts", "README.md", "search.ts"]],
  [
    "search",
    [
      "search.ts",
      "|searching.md",
      "SearchBar.tsx",
      "searchIndex.ts",
      "search.test.ts",
      "searchHelpers.ts",
    ],
  ],
  [
    "srch",
    [
      "|search.ts",
      "searching.md",
      "searchIndex.ts",
      "search.test.ts",
      "searchHelpers.ts",
      "SearchBar.tsx",
    ],
  ],
  ["sbar", ["|SearchBar.tsx"]],
  ["pc", ["|project.ts", "ProjectCard.tsx", "SearchBar.tsx"]],
  ["proj", ["project.ts", "|ProjectCard.tsx"]],
  ["utils/s", ["strings.ts", "|searchHelpers.ts"]],
  ["test", ["|search.test.ts", "searchHelpers.ts"]],
  ["read", ["README.md", "|ProjectCard.tsx", "searchIndex.ts"]],
  ["index", ["|searchIndex.ts"]],
  [
    "ts",
    [
      "search.ts",
      "project.ts",
      "strings.ts",
      "|tsconfig.json",
      "SearchBar.tsx",
      "searchIndex.ts",
      "search.test.ts",
      "ProjectCard.tsx",
      "searchHelpers.ts",
    ],
  ],
  ["local", []],
  ["left", []],
  [
    "search.ts:12",
    ["search.ts", "|search.test.ts", "searchIndex.ts", "searchHelpers.ts", "SearchBar.tsx"],
  ],
  [
    "search:20:7",
    [
      "search.ts",
      "|searching.md",
      "SearchBar.tsx",
      "searchIndex.ts",
      "search.test.ts",
      "searchHelpers.ts",
    ],
  ],
];

export async function seedQuickOpen(project: Awaited<ReturnType<typeof fixture>>) {
  for (const [path, text] of Object.entries(quickOpenFiles))
    await Bun.write(join(project.root, path), text);
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "core.autocrlf=false",
        "-c",
        "user.name=Demo",
        "-c",
        "user.email=demo@example.invalid",
        "-c",
        "commit.gpgSign=false",
        "-c",
        "core.hooksPath=/dev/null",
        ...args,
      ],
      { cwd: project.root },
    );
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-qm", "Initial");
  const db = new Database(project.database);
  try {
    const { root, data } = db
      .query<{ root: string; data: string }, []>("SELECT root, data FROM projects")
      .get()!;
    const state = JSON.parse(data);
    const thread = state.threads.find((t: { id: string }) => t.id === state.current);
    Object.assign(thread, { tabs: quickOpenRecent, active: "src/search.ts" });
    db.run("UPDATE projects SET data=? WHERE root=?", [JSON.stringify(state), root]);
  } finally {
    db.close();
  }
}

export async function verifyQuickOpen(page: Page, root: string, native = false) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const dir = process.env.WCB_NAV_SHOTS;
  const shot = async (name: string) => {
    if (!dir) return;
    await mkdir(dir, { recursive: true });
    await page.screenshot({
      path: join(dir, (native ? "desktop-" : "web-") + name + ".png"),
      animations: "disabled",
    });
  };
  const dialog = page.getByRole("dialog", { name: "Go to File" });
  const input = dialog.getByRole("combobox");
  const rows = () =>
    dialog
      .locator(".wc-pick-row")
      .evaluateAll((nodes) =>
        nodes.map(
          (n) =>
            (n.querySelector(".wc-pick-section")?.textContent === "file results" ? "|" : "") +
            n.querySelector(".clip > span")!.textContent,
        ),
      );
  const caret = () =>
    page
      .locator(".we-input")
      .first()
      .evaluate((node) => {
        const input = node as HTMLTextAreaElement;
        const before = input.value.slice(0, input.selectionStart).split("\n");
        return [before.length, before.at(-1)!.length + 1];
      });
  const selected = () =>
    page
      .locator('.we-group button[aria-current="page"]')
      .evaluateAll((nodes) => nodes.map((n) => n.getAttribute("data-tip")));
  await page.locator(".we-input").first().waitFor();
  await page.locator(".we-input").first().click();
  await page.keyboard.press("Control+p");
  await dialog.waitFor();
  assert.equal(await input.getAttribute("placeholder"), "Search files by name (append : to go to line)");
  assert.deepEqual(await rows(), quickOpenCases[0][1]);
  assert.equal(await dialog.locator(".wc-pick-section").first().innerText(), "recently opened");
  await page.mouse.move(1, 1);
  await shot("quick-open-empty");
  const observed: Record<string, string[]> = {};
  for (const [query, expected] of quickOpenCases.slice(1)) {
    await input.fill(query);
    await page
      .waitForFunction(
        ([want]) =>
          JSON.stringify(
            [...document.querySelectorAll(".wc-files .wc-pick-row")].map(
              (n) =>
                (n.querySelector(".wc-pick-section")?.textContent === "file results" ? "|" : "") +
                n.querySelector(".clip > span")!.textContent,
            ),
          ) === want,
        [JSON.stringify(expected)],
        { timeout: 3000 },
      )
      .catch(() => {});
    observed[query] = await rows();
    if (["search", "srch", "pc", "utils/s"].includes(query))
      await shot("quick-open-" + query.replace("/", "_"));
  }
  if (dir)
    await Bun.write(
      join(dir, (native ? "desktop" : "web") + "-ranking.json"),
      JSON.stringify(observed, null, 2),
    );
  for (const [query, expected] of quickOpenCases.slice(1))
    assert.deepEqual(observed[query], expected, query);
  await input.fill("srch");
  const marks = (label: string) =>
    dialog.locator(".wc-pick-row", { hasText: label }).first().locator("mark").allInnerTexts();
  await page.waitForFunction(() => document.querySelectorAll(".wc-files .wc-pick-row").length === 6);
  assert.deepEqual(await marks("SearchBar.tsx"), ["S", "rch"]);
  const colors = await dialog
    .locator(".wc-pick-row:has(mark)")
    .evaluateAll((rows) =>
      rows.slice(0, 2).map((row) => getComputedStyle(row.querySelector("mark")!).color),
    );
  assert.deepEqual(colors, ["rgb(223, 225, 229)", "rgb(117, 170, 255)"], "focused and resting match");
  await input.fill("utils/s");
  await page.waitForFunction(() => document.querySelectorAll(".wc-files .wc-pick-row").length === 2);
  assert.deepEqual(await marks("strings.ts"), ["s", "utils"]);
  await input.fill("left");
  await dialog.getByText("No matching results").waitFor();

  const source = (await Bun.file(join(root, "src/search.ts")).text()).split("\n");
  await input.fill("search.ts:12");
  await page.keyboard.press("Enter");
  await dialog.waitFor({ state: "hidden" });
  await page.waitForFunction(() => document.activeElement?.matches(".we-input"));
  assert.deepEqual(await selected(), ["src/search.ts"]);
  assert.deepEqual(await caret(), [12, 1]);
  await page.keyboard.press("Control+p");
  await input.fill("search:20:7");
  await page.keyboard.press("Enter");
  await dialog.waitFor({ state: "hidden" });
  await page.waitForFunction(() => {
    const input = document.querySelector<HTMLTextAreaElement>(".we-input")!;
    return input.value.slice(0, input.selectionStart).split("\n").length === 20;
  });
  assert.deepEqual(await caret(), [20, 7]);
  assert(source[19].length >= 6);
  await page.keyboard.press("Control+p");
  await input.fill("search:999");
  await page.keyboard.press("Enter");
  await dialog.waitFor({ state: "hidden" });
  await page.waitForFunction((n) => {
    const input = document.querySelector<HTMLTextAreaElement>(".we-input")!;
    return input.value.slice(0, input.selectionStart).split("\n").length === n;
  }, source.length);

  await page.keyboard.press("Control+p");
  await input.fill("strings");
  await dialog.locator(".wc-pick-row", { hasText: "strings.ts" }).waitFor();
  await page.keyboard.press("ArrowRight");
  await page.waitForFunction(() =>
    document.querySelector('button[aria-current="page"][data-tip="src/utils/strings.ts"]'),
  );
  assert(await dialog.isVisible(), "Right Arrow keeps Go to File open");
  await shot("quick-open-right-arrow");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual(await selected(), ["src/utils/strings.ts"]);

  // Like W Code, Ctrl+Enter and Alt+Enter each open a new group to the right with only that file.
  const groupTabs = () =>
    page
      .locator(".we-group")
      .evaluateAll((groups) =>
        groups.map((g) =>
          [...g.querySelectorAll("button[data-tip]")].map((b) => b.getAttribute("data-tip")),
        ),
      );
  // A group shows its split button only once its file has loaded.
  await page.locator(".we-group").getByLabel("Split Editor Right").waitFor();
  const before = (await groupTabs())[0];
  for (const [name, key] of [
    ["SearchBar", "Control+Enter"],
    ["ProjectCard", "Alt+Enter"],
  ] as const) {
    await page.keyboard.press("Control+p");
    await input.fill(name);
    await dialog.locator(".wc-pick-row", { hasText: name }).first().waitFor();
    if (name === "SearchBar") {
      await dialog
        .locator(".wc-pick-row[aria-selected=true] button[aria-label='Open to the Side']")
        .waitFor();
      await shot("quick-open-side-button");
    }
    await page.keyboard.press(key);
    await dialog.waitFor({ state: "hidden" });
  }
  await page.waitForFunction(() => document.querySelectorAll(".we-group").length === 3);
  const groups = await groupTabs();
  assert.deepEqual(groups[0], before);
  assert.deepEqual(
    groups.slice(1).map((g) => g.filter((t) => t?.includes("/"))),
    [["src/components/SearchBar.tsx"], ["src/components/ProjectCard.tsx"]],
  );
  await shot("quick-open-side");

  // Opening the active file to the side moves only the new group's caret to the line.
  const lines = () =>
    page.locator(".we-group").evaluateAll((groups) =>
      groups.map((g) => {
        const input = g.querySelector<HTMLTextAreaElement>(".we-input")!;
        return input.value.slice(0, input.selectionStart).split("\n").length;
      }),
    );
  for (const [from, path, line] of [
    [0, "src/search.ts", 12],
    [2, "src/components/ProjectCard.tsx", 2],
  ] as const) {
    const source = page.locator(".we-group").nth(from);
    await source.locator(`button[data-tip="${path}"]`).click();
    await source.locator(`button[aria-current="page"][data-tip="${path}"]`).waitFor();
    const at = (await lines())[from];
    assert.notEqual(at, line);
    await page.keyboard.press("Control+p");
    await input.fill(path.split("/").at(-1) + ":" + line);
    await dialog.locator(".wc-pick-row").first().waitFor();
    await page.keyboard.press("Control+Enter");
    await dialog.waitFor({ state: "hidden" });
    await page
      .locator(".we-group")
      .nth(from + 1)
      .locator(`button[aria-current="page"][data-tip="${path}"]`)
      .waitFor();
    await page.waitForFunction(
      ([group, line]) => {
        const input = document
          .querySelectorAll(".we-group")
          [group]?.querySelector<HTMLTextAreaElement>(".we-input");
        return input?.value.slice(0, input.selectionStart).split("\n").length === line;
      },
      [from + 1, line],
      { timeout: 5000 },
    );
    assert.equal((await lines())[from], at, "The source group keeps its own position");
  }

  await page.keyboard.press("Control+p");
  await input.fill(">keyboard");
  const palette = page.getByRole("combobox", { name: "Type a command" });
  await palette.waitFor();
  assert.equal(await palette.inputValue(), "keyboard");
  await page.keyboard.press("Escape");
  await page.keyboard.press("F1");
  await palette.waitFor();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+Shift+p");
  await palette.waitFor();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Alt+v");
  await page.getByRole("menu", { name: "View" }).getByText("Go to File…").click();
  await dialog.waitFor();
  await page.keyboard.press("Escape");
  assert.deepEqual(errors, []);
}

export async function seedProjects(profile: string, database: string) {
  const db = new Database(database);
  try {
    for (const name of ["atlas", "field-notes"]) {
      const folder = join(profile, name);
      await mkdir(folder);
      await cp(join(profile, "orbit", "src"), join(folder, "src"), { recursive: true });
      db.run("INSERT INTO projects SELECT ?, data FROM projects LIMIT 1", [await realpath(folder)]);
    }
  } finally {
    db.close();
  }
}

export async function verifyNavigation(page: Page, native = false) {
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    if (error.message !== "Canceled") errors.push(error.message);
  });
  page.setDefaultTimeout(5000);
  const press = (key: string) => page.keyboard.press(key);
  const shot = async (name: string) => {
    const dir = process.env.WCB_NAV_SHOTS;
    if (!dir) return;
    await mkdir(dir, { recursive: true });
    await page.screenshot({
      path: join(dir, (native ? "desktop-" : "web-") + name + ".png"),
      animations: "disabled",
    });
  };
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const picker = page.getByRole("dialog", { name: "Select Projects" });
  const menu = page.getByRole("menu");
  await page.locator(".wc-titlebar").waitFor();
  await page.evaluate(() => document.fonts.ready);
  await page.mouse.move(600, 22);
  assert.equal((await page.locator(".wc-titlebar").boundingBox())?.height, 44);
  assert.equal((await page.locator(".wc-thread-tools").boundingBox())?.width, 40);
  if (native) {
    assert.equal(await page.locator(".wc-window-controls button:visible").count(), 3);
    assert.equal((await button("Maximize").boundingBox())?.width, 46);
  } else {
    assert.equal(await page.locator(".wc-window-controls").count(), 0);
    assert.equal((await page.locator(".wc-hamburger svg").boundingBox())?.x, 14);
    assert.equal((await page.locator(".wc-workspace svg").first().boundingBox())?.x, 53);
  }
  await shot("navigation");
  await button("Application Menu").click();
  await page.getByRole("menu", { name: "File" }).waitFor();
  await press("ArrowRight");
  await page.getByRole("menu", { name: "Edit" }).waitFor();
  await press("ArrowLeft");
  await press("End");
  assert.match(await page.locator(":focus").innerText(), /Settings/);
  await press("Home");
  await shot("file");
  await press("Escape");
  await menu.waitFor({ state: "hidden" });
  await press("Alt");
  await page.getByRole("menu", { name: "File" }).waitFor();
  await press("Alt");
  await menu.waitFor({ state: "hidden" });
  await press("Alt+v");
  await page.getByRole("menu", { name: "View" }).waitFor();
  await menu.getByText("Thread Files").click();
  assert.equal(await button("Thread Files").getAttribute("aria-expanded"), "true");
  await button("Thread Files").click();
  assert.equal(await button("Thread Files").getAttribute("aria-expanded"), "false");
  await button("Conversation").click();
  await button("Select Projects").click();
  if (native) await picker.getByText("atlas", { exact: true }).waitFor();
  else assert.equal(await picker.locator(".wc-pick").count(), 1);
  await picker.getByText("orbit", { exact: true }).click();
  assert.equal(await picker.locator('.wc-pick[aria-pressed="true"] .clip').innerText(), "orbit");
  await page.mouse.move(600, 22);
  await shot("projects");
  await press("Escape");
  await picker.waitFor({ state: "hidden" });
  await press("Control+o");
  await picker.waitFor();
  await button("Show all Projects").click();
  await picker.waitFor({ state: "hidden" });
  assert.match(await button("Select Projects").innerText(), /All Projects/);
  await press("Control+k");
  const input = page.locator('input[aria-label="Type a command"]');
  await input.fill("keyboard shortcuts");
  await press("Escape");
  await press("Control+Shift+p");
  await input.fill("Add keyboard shortcuts");
  await press("Enter");
  await page.locator(".chat-head").getByText("Add keyboard shortcuts").waitFor();
  await press("Control+[");
  await page.locator(".chat-head").getByText("Improve project search").waitFor();
  // The active editor owns indentation. Focus the navigation controls for history.
  await button("Select Projects").focus();
  await press("Control+]");
  await page.locator(".chat-head").getByText("Add keyboard shortcuts").waitFor();
  const sidebar = page.locator(".sidebar-host");
  await press("Control+b");
  await sidebar.waitFor({ state: "hidden" });
  assert.equal(await sidebar.count(), 1, "The hidden sidebar should stay mounted");
  await press("Control+b");
  await sidebar.waitFor({ state: "visible" });
  await press("Control+u");
  await page.getByText(/Codex · 2 replies/).waitFor();
  await press("Escape");
  await button("Select Projects").click();
  await button("New Thread in orbit").click();
  await page.locator(".chat-head").getByText("New thread").waitFor();
  assert.deepEqual(errors, []);
}

// A real sibling checkout, independent of any repository on the developer's machine.
async function seedCheckout(project: Awaited<ReturnType<typeof fixture>>) {
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "core.autocrlf=false",
        "-c",
        "user.name=Demo",
        "-c",
        "user.email=demo@example.invalid",
        "-c",
        "commit.gpgSign=false",
        "-c",
        "core.hooksPath=/dev/null",
        ...args,
      ],
      {
        cwd: project.root,
        windowsHide: true,
        env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))),
      },
    );
  git("init", "-q");
  git("add", "src");
  git("commit", "-qm", "Orbit fixture");
  const sibling = join(project.profile, "orbit-tools");
  git("worktree", "add", "-q", "--detach", sibling);
  const db = new Database(project.database);
  try {
    db.run("INSERT INTO projects SELECT ?, data FROM projects LIMIT 1", [await realpath(sibling)]);
  } finally {
    db.close();
  }
}

async function verifyPickerPreferences(page: Page) {
  const picker = page.getByRole("dialog", { name: "Select Projects" });
  const labels = () => picker.locator(".wc-pick .clip").allTextContents();
  const settings = page.getByRole("dialog", { name: "Settings" });
  const change = async (order: string, grouping: boolean) => {
    await page.keyboard.press("Control+,");
    await choose(settings.getByLabel("Project order", { exact: true }), order);
    const toggle = settings.getByRole("switch", { name: "Project grouping" });
    if ((await toggle.getAttribute("aria-checked")) !== String(grouping)) await toggle.click();
    await page.keyboard.press("Escape");
    await settings.waitFor({ state: "hidden" });
    await page.locator(".threadbar .tb-open").first().click({ button: "right" });
    await page.getByRole("menuitem", { name: "Select Projects…" }).click();
    await picker.waitFor();
    // Opening focuses the first project a moment later, which would steal the next key.
    await picker.locator(".wc-pick:focus").waitFor();
  };
  await page.getByRole("button", { name: "Select Projects" }).click();
  const expand = picker.getByRole("button", { name: "Project worktrees" });
  await expand.waitFor();
  assert.equal((await labels()).length, 3);
  const groupedCount = picker.locator(".wc-pick[aria-pressed] small");
  const total = Number(await groupedCount.innerText());
  await expand.click();
  await picker.getByText("orbit-tools", { exact: true }).waitFor();
  assert.equal(total, Number(await groupedCount.innerText()) + 5);
  await page.mouse.move(600, 22);
  if (process.env.WCB_NAV_SHOTS)
    await page.screenshot({
      path: join(process.env.WCB_NAV_SHOTS, "grouped-worktrees.png"),
      animations: "disabled",
    });
  await Promise.all([
    page.waitForResponse((response) => response.url().endsWith("/api/openRecent") && response.ok()),
    picker.getByRole("button", { name: "New Thread in orbit-tools" }).click(),
  ]);

  // Exercise optional activity metadata even against a count-only host.
  await page.route("**/api/recentProjects", async (route) => {
    const response = await route.fetch();
    const projects: RecentProject[] = await response.json();
    await route.fulfill({
      response,
      json: projects.map((p) => ({
        ...p,
        createdAt: p.name === "atlas" ? 200 : 100,
        updatedAt: p.name === "atlas" ? 100 : 200,
      })),
    });
  });
  await change("created_at", false);
  await page.waitForFunction(
    () => document.querySelectorAll(".wc-pick .clip")[1]?.textContent === "atlas",
  );
  assert.deepEqual(await labels(), ["orbit", "atlas", "orbit-tools", "field-notes"]);
  await page.keyboard.press("Escape");
  await change("updated_at", false);
  assert.deepEqual(await labels(), ["orbit", "orbit-tools", "field-notes", "atlas"]);
  await page.keyboard.press("Escape");
  await change("manual", true);
  await expand.waitFor();
  const atlas = picker.locator(".wc-pick").filter({ hasText: "atlas" });
  await atlas.press("Alt+ArrowUp");
  assert.deepEqual(await labels(), ["orbit", "atlas", "field-notes"]);
  await atlas.dragTo(picker.locator(".wc-pick").first());
  assert.deepEqual(await labels(), ["atlas", "orbit", "field-notes"]);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Select Projects" }).click();
  assert.deepEqual(await labels(), ["atlas", "orbit", "field-notes"]);
  await page.keyboard.press("Escape");
  await page.unroute("**/api/recentProjects");
}

if (import.meta.main) {
  const project = await fixture();
  await seedProjects(project.profile, project.database);
  await seedCheckout(project);
  const web = startHost({ ...project, assets: resolve("dist") });
  const opened: [string, boolean][] = [];
  const host = startHost({
    ...project,
    assets: resolve("dist"),
    open: async () => true,
    openWorktree: () => ({}),
    openRecent: (folder, create) => opened.push([folder, create]),
  });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1550, height: 824 },
      reducedMotion: "reduce",
    });
    const files = await fixture();
    await seedQuickOpen(files);
    const quick = startHost({ ...files, assets: resolve("dist") });
    try {
      await page.goto(quick.url);
      await verifyQuickOpen(page, files.root);
    } finally {
      quick.close();
      await rm(files.profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }).catch(
        () => console.log("Go to File fixture cleanup pending: " + files.profile),
      );
    }
    await page.goto(web.url);
    await page.locator(".we-input").first().waitFor();
    await verifyNavigation(page);
    await page.goto(host.url);
    await page.locator(".wc-titlebar").waitFor();
    for (const create of [false, true]) {
      await page.getByRole("button", { name: "Select Projects" }).click();
      if (create) await page.getByLabel("New Thread in atlas").click();
      else await page.locator(".wc-pick").getByText("atlas").click();
      const path = await realpath(join(project.profile, "atlas"));
      await page.waitForLoadState("networkidle");
      assert.deepEqual(opened.at(-1), [path, create]);
    }
    await verifyPickerPreferences(page);
    assert.deepEqual(opened.at(-1), [await realpath(join(project.profile, "orbit-tools")), true]);
    await page.setViewportSize({ width: 360, height: 520 });
    await page.getByRole("button", { name: "Application Menu" }).click();
    await page.getByRole("menuitem", { name: "Help" }).hover();
    const box = await page.getByRole("menu", { name: "Help" }).boundingBox();
    assert(box && box.x >= 0 && box.x + box.width <= 360);
    await page.mouse.click(100, 400);
    await page.getByRole("menu").waitFor({ state: "hidden" });
    console.log("Navigation passed in Chromium with three isolated projects and a linked worktree");
  } finally {
    await browser.close();
    host.close();
    web.close();
    await rm(project.profile, { recursive: true, force: true });
  }
}
