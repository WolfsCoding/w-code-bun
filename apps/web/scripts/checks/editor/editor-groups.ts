import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { fixture } from "@w-code/testing/fixture";
import { draftOf, tip } from "@w-code/testing/ui";
import { startHost } from "@w-code/server";
import { withCleanup } from "../cleanup";
import { repoPath } from "@w-code/testing/repo";

// Run after build:web. Uses an isolated Orbit workspace and a disposable database.
const project = await fixture();
await withCleanup(async (defer) => {
  defer(() => rm(project.profile, { recursive: true, force: true }));
  const host = startHost({ ...project, assets: repoPath("dist") });
  defer(() => host.close());
  const browser = await chromium.launch({ ignoreDefaultArgs: ["--hide-scrollbars"] });
  defer(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1550, height: 824 } });
  const failures: string[] = [];
  page.on("pageerror", (error) => failures.push(error.message));
  page.setDefaultTimeout(4500);
  await page.goto(host.url);
  const title = (name: string) => tip(page, name);
  const inputs = page.getByRole("textbox", { name: /Code editor/ });
  const first = inputs.first(),
    second = inputs.nth(1);
  const press = (key: string) => page.keyboard.press(key);
  const view = (index: number) =>
    inputs
      .nth(index)
      .evaluate((n: HTMLTextAreaElement) => [
        n.selectionStart,
        n.selectionEnd,
        n.scrollTop,
        n.scrollLeft,
      ]);
  const capture = async (name: string) => {
    const dir = process.env.WCB_EDITOR_SHOTS;
    if (dir) {
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({
        path: join(dir, name + ".png"),
        caret: "initial",
        animations: "disabled",
      });
    }
  };
  await first.waitFor();
  await capture("workbench");
  await first.focus();
  await press("Control+Home");
  await first.evaluate((node: HTMLTextAreaElement) => {
    const at = node.value.indexOf("searchProjects") + 3;
    node.setSelectionRange(at, at);
  });
  await press("Control+k");
  await press("Control+i");
  await page.getByRole("tooltip").filter({ hasText: "searchProjects" }).waitFor();
  await capture("quick-info");
  await press("Escape");
  await page.locator("footer").getByText("2 spaces", { exact: true }).waitFor();
  const baselineText = await first.inputValue();
  for (const direction of ["forward", "backward"] as const) {
    await first.evaluate((node: HTMLTextAreaElement, dir) => {
      node.setSelectionRange(2, 9, dir);
    }, direction);
    const col = direction === "forward" ? 10 : 3;
    await page.locator("footer").getByText(`Ln 1, Col ${col} (7 selected)`, { exact: true }).waitFor();
  }
  await press("Control+Home");
  await press("Control+h");
  const find = page.getByRole("textbox", { name: "Find", exact: true });
  await find.fill("(");
  await press("Alt+r");
  await page.getByText("Invalid regular expression", { exact: true }).waitFor();
  assert(await title("Replace all").isDisabled());
  await capture("regex-invalid");
  await find.fill("(?<name>limit) = (10)");
  await page.locator(".we-strip [role=status]").getByText("1 of 1", { exact: true }).waitFor();
  const replace = page.getByRole("textbox", { name: "Replace", exact: true });
  await replace.fill("$<name> = $2 + 5");
  await capture("regex");
  await replace.press("Control+Enter");
  await press("Escape");
  assert.equal(await first.inputValue(), baselineText.replace("limit = 10", "limit = 10 + 5"));
  await press("Control+z");
  assert.equal(await first.inputValue(), baselineText);
  await title("src/project.ts").click({ button: "right" });
  await page.getByText("Pin tab", { exact: true }).click();
  await title("Unpin project.ts").waitFor();
  assert.equal(await page.locator(".tab").first().getAttribute("data-pinned"), "true");
  await first.focus();
  await press("Control+Home");
  await press("Shift+End");
  const original = await view(0);
  assert(original[1] > original[0]);
  await title("Split Editor Right").click();
  await second.waitFor();
  assert.deepEqual(await view(1), original);
  await press("Control+End");
  await page.keyboard.type("// shared edit");
  assert((await first.inputValue()).endsWith("// shared edit"));
  assert.deepEqual(await view(0), original);
  await press("Control+z");
  assert(!(await first.inputValue()).includes("shared edit"));
  const beforeJump = await view(1);
  await press("Control+g");
  const location = page.getByRole("textbox", { name: "Go to line", exact: true });
  await location.fill("abc");
  await location.press("Enter");
  assert(await location.evaluate((el) => el === document.activeElement));
  assert.deepEqual(await view(1), beforeJump);
  await location.fill("1:1");
  const marker = page.locator('.we-row[data-preview-line][data-row="0"]');
  await marker.waitFor();
  assert.equal(await marker.locator(".we-word").count(), 0);
  assert.equal(await marker.evaluate((row) => row.classList.contains("we-active")), false);
  assert.deepEqual((await view(1)).slice(0, 2), beforeJump.slice(0, 2));
  await press("Escape");
  assert.equal(await marker.count(), 0);
  assert.deepEqual(await view(1), beforeJump);
  assert.deepEqual(await view(0), original);
  await press("Control+g");
  await page.keyboard.type("18:5");
  await press("Enter");
  await press("Shift+End");
  const right = await view(1);
  assert.notDeepEqual(right, original);
  const sash = page.getByRole("separator", { name: "Resize editor groups" });
  await sash.press("ArrowRight");
  assert.equal(await sash.getAttribute("aria-valuenow"), "55");
  await sash.dblclick();
  assert.equal(await sash.getAttribute("aria-valuenow"), "50");
  const rect = (await sash.boundingBox())!;
  await page.mouse.move(rect.x + 2, rect.y + 100);
  await page.mouse.down();
  await page.mouse.move(rect.x + 54, rect.y + 100);
  await page.mouse.up();
  const width = (await first.boundingBox())!.width;
  assert(width > (await second.boundingBox())!.width + 80);
  await page.locator(".threadbar").getByText("Add keyboard shortcuts", { exact: true }).click();
  await first.waitFor({ state: "detached" });
  await page.locator(".threadbar").getByText("Improve project search", { exact: true }).click();
  await second.waitFor();
  assert.deepEqual(await view(0), original);
  assert.deepEqual(await view(1), right);
  await page.waitForTimeout(350);
  await page.reload();
  await second.waitFor();
  assert.deepEqual(await view(0), original);
  assert.deepEqual(await view(1), right);
  assert.equal((await first.boundingBox())!.width, width);
  assert(await second.evaluate((n) => document.activeElement === n));
  await title("Unpin project.ts").waitFor();
  // Hold a cold read until the original editor is actually gone. A cached
  // tab switch alone does not exercise the group's Find session lifetime.
  const groups = page.getByRole("region", { name: "Editor group", exact: true });
  const groupFind = (i: number) => groups.nth(i).getByRole("textbox", { name: "Find", exact: true });
  // Regex mode can survive the earlier reload. Wait for navigation to finish.
  const waitForMatches = (i: number) =>
    groups.nth(i).locator('.we-strip [role=status][aria-busy="false"]').waitFor({ state: "attached" });
  await first.focus();
  await press("Control+f");
  await groupFind(0).fill("Project");
  const loading = Promise.withResolvers<void>();
  await page.route("**/api/read", async (route) => {
    if (route.request().postDataJSON()[1] === "src/project.ts") await loading.promise;
    await route.continue();
  });
  try {
    await title("src/project.ts").click();
    await groups.first().getByText("Opening file…").waitFor();
    assert.equal(await inputs.count(), 1);
  } finally {
    loading.resolve();
  }
  await page.getByRole("textbox", { name: /Code editor.*project.ts/ }).waitFor();
  await page.unroute("**/api/read");
  assert.equal(await groupFind(0).inputValue(), "Project");
  assert.equal(await groupFind(1).count(), 0);
  await second.focus();
  await press("Control+f");
  await groupFind(1).fill("query");
  await capture("split-find");
  await tip(groups.first(), "src/search.ts").click();
  assert.equal(await groupFind(0).inputValue(), "Project");
  assert.equal(await groupFind(1).inputValue(), "query");
  await groupFind(0).press("Escape");
  await title("src/project.ts").click();
  await page.getByRole("textbox", { name: /Code editor.*project.ts/ }).waitFor();
  assert.equal(await groupFind(0).count(), 0);
  await first.focus();
  await press("Control+Home");
  await press("F3");
  assert.equal(await groupFind(0).inputValue(), "Project");
  await waitForMatches(0);
  assert(await first.evaluate((n) => document.activeElement === n));
  const projectStart = (await first.inputValue()).indexOf("Project");
  assert(projectStart >= 0);
  assert.deepEqual((await view(0)).slice(0, 2), [projectStart, projectStart + "Project".length]);
  await press("Escape");
  await groupFind(1).press("Escape");
  await second.focus();
  await press("Control+End");
  await press("Shift+F3");
  assert.equal(await groupFind(1).inputValue(), "query");
  await waitForMatches(1);
  const queryStart = baselineText.lastIndexOf("query");
  assert.deepEqual((await view(1)).slice(0, 2), [queryStart, queryStart + "query".length]);
  await press("Escape");
  assert((await second.inputValue()).includes("searchProjects"));
  await capture("split");
  await title("More Editor Actions").first().click();
  await capture("tab-actions");
  await page.getByText("Join All Editor Groups", { exact: true }).click();
  assert.equal(await inputs.count(), 1);
  assert.equal(await page.locator(".tab").count(), 2);
  await first.focus();
  await press("Control+End");
  await page.keyboard.type("// shared draft");
  await title("Split Editor Right").click();
  await second.waitFor();
  await title("More Editor Actions").last().click();
  await page.getByRole("button", { name: "Close project.ts", exact: true }).click();
  assert.equal(await inputs.count(), 1);
  assert((await first.inputValue()).endsWith("// shared draft"));
  assert.equal(await page.getByRole("alertdialog").count(), 0);
  await first.focus();
  await press("Control+z");
  assert(!(await first.inputValue()).includes("shared draft"));
  // Forking reuses group IDs and buffers, but never the parent's Find session.
  await press("Control+f");
  await find.fill("parent-only");
  await title("Fork thread with context").click();
  await page
    .locator(".chat-head")
    .getByText(/Fork · Improve project search/)
    .waitFor();
  await first.waitFor();
  assert.equal(await find.count(), 0);
  await first.focus();
  await press("Control+Home");
  await press("F3");
  assert.equal(await find.inputValue(), "export");
  await waitForMatches(0);
  await press("Escape");

  // Workspace flags seed a new file, but each mounted editor keeps its own
  // options. A toggle in a stale sibling must only update that one flag.
  const flags = async (group: number) =>
    groups
      .nth(group)
      .locator(".we-strip button[aria-pressed]")
      .evaluateAll((buttons) =>
        Object.fromEntries(
          buttons.map((b) => [b.getAttribute("aria-label"), b.getAttribute("aria-pressed") === "true"]),
        ),
      );
  const enabled = {
    "Match case": true,
    "Match whole word": true,
    "Use Regular Expression": true,
    "Preserve Case": true,
    "Find in Selection": false,
  };
  await first.press("Control+h");
  await groupFind(0).fill("group-only-query");
  await replace.fill("group-only-replacement");
  for (const [label, key] of Object.entries({
    "Match case": "c",
    "Match whole word": "w",
    "Use Regular Expression": "r",
    "Preserve Case": "p",
  })) {
    if (!(await flags(0))[label]) await groupFind(0).press("Alt+" + key);
  }
  assert.deepEqual(await flags(0), enabled);
  await title("Split Editor Right").click();
  await second.waitFor();
  await second.press("Control+h");
  assert.deepEqual(await flags(1), enabled);
  assert.notEqual(await groupFind(1).inputValue(), "group-only-query");
  await groupFind(1).press("Alt+r");
  assert.equal((await flags(1))["Use Regular Expression"], false);
  await groupFind(0).press("Escape");
  await first.press("Control+h");
  assert.deepEqual(await flags(0), enabled);
  const saved = page.waitForResponse((response) => {
    if (!response.url().endsWith("/api/persist") || !response.ok()) return false;
    const [state] = response.request().postDataJSON();
    return state.findOptions?.whole === false && state.findOptions.regex === false;
  });
  await groupFind(0).press("Alt+w");
  assert.deepEqual(await flags(0), { ...enabled, "Match whole word": false });
  const [snapshot] = (await saved).request().postDataJSON();
  assert.deepEqual(snapshot.findOptions, {
    matchCase: true,
    whole: false,
    regex: false,
    preserveCase: true,
  });
  assert(!JSON.stringify(snapshot).includes("group-only-"));
  await capture("find-options");

  // GitHub pages occupy the focused group in W Code. Its Find stays open and
  // rebinds the model on return. A sibling keeps its own flags and scope.
  const scoped = async (i: number) => {
    const node = inputs.nth(i);
    await groupFind(i).press("Escape");
    await node.press("Control+a");
    await node.press("Control+h");
    await groupFind(i).fill("group-only-" + i);
    await groupFind(i).press("Alt+l");
    assert.equal((await flags(i))["Find in Selection"], true);
    await node.press("Control+Home");
    await node.press("Shift+End");
  };
  const workspace = { ...enabled, "Match whole word": false, "Use Regular Expression": false };
  const pages = page.getByRole("navigation", { name: "Pages" });
  const visit = async (panel: "Issues" | "Pull Requests", index: number) => {
    const sibling = 1 - index;
    await groupFind(index).focus();
    const previous = await flags(sibling);
    const views = [await view(0), await view(1)];
    await pages.getByRole("button", { name: panel, exact: true }).click();
    const back = pages.getByRole("button", { name: "Back", exact: true });
    await back.waitFor();
    assert.equal(await page.locator(".we-input, .we-find, .we-actions").count(), 0);
    await press("F3");
    await press("Alt+w");
    await back.click();
    await second.waitFor();
    assert.equal(await groupFind(0).inputValue(), "group-only-0");
    assert.equal(await groupFind(1).inputValue(), "group-only-1");
    assert.deepEqual(await flags(index), workspace);
    assert.deepEqual(await flags(sibling), previous);
    assert.equal(await groups.nth(index).locator(".we-scope").count(), 0);
    assert((await groups.nth(sibling).locator(".we-scope").count()) > 0);
    assert.deepEqual([await view(0), await view(1)], views);
    await capture(panel === "Issues" ? "find-after-issues" : "find-after-pulls");
  };
  await scoped(0);
  await scoped(1);
  await capture("find-before-issues");
  await visit("Issues", 1);
  await scoped(1);
  await visit("Pull Requests", 0);
  // Dismissing Find is independent of hiding the group.
  await groupFind(1).press("Escape");
  await pages.getByRole("button", { name: "Issues", exact: true }).click();
  await pages.getByRole("button", { name: "Back", exact: true }).click();
  await second.waitFor();
  assert.equal(await groupFind(1).count(), 0);
  await second.press("F3");
  assert.equal(await groupFind(1).inputValue(), "group-only-1");
  await page.reload();
  await second.waitFor();
  assert.equal(await find.count(), 0);
  await first.press("Control+Home");
  await first.press("Control+h");
  assert.deepEqual(await flags(0), {
    ...enabled,
    "Match whole word": false,
    "Use Regular Expression": false,
  });
  assert.equal(await groupFind(0).inputValue(), "");
  assert.equal(await replace.inputValue(), "");
  await capture("find-options-reloaded");
  await second.press("Control+Home");
  await second.press("Control+h");
  assert.equal(await groupFind(1).inputValue(), "");
  assert.deepEqual(await flags(1), workspace);
  // Closing a split destroys its session, even when the file stays open.
  await groupFind(1).fill("group-only-closed");
  await second.press("Control+w");
  assert.equal(await inputs.count(), 1);
  await title("Split Editor Right").click();
  await second.waitFor();
  assert.equal(await groupFind(1).count(), 0);
  await second.press("Control+Home");
  await second.press("Control+h");
  assert.equal(await groupFind(1).inputValue(), "");

  // A file that loads late leaves the focus with the message being typed, and its text alone.
  const reading = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route("**/api/read", async (route) => {
    reading.resolve();
    await release.promise;
    await route.continue();
  });
  const onDisk = await first.inputValue();
  await page.reload();
  await reading.promise;
  const composer = page.getByLabel("Message agent");
  await composer.click();
  await page.keyboard.type("half a ");
  release.resolve();
  await first.waitFor();
  await page.keyboard.type("message");
  assert.equal(await draftOf(composer), "half a message");
  assert.equal(await first.inputValue(), onDisk);
  await page.unroute("**/api/read");
  // With nothing being typed, the editor still takes it.
  await composer.fill("");
  await page.reload();
  await page.locator(".we-input:focus").waitFor();
  assert.deepEqual(failures, []);
  console.log(
    "Editor groups passed: pins, shared text, undo, independent views, split resize, reload, focus, join, cold tab Find, F3, Shift+F3, fork isolation, workspace flags, stale siblings and Find restoration after Issues and Pull Requests, and a late file that leaves the message box its focus.",
  );
});
