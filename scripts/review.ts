import { chromium } from "playwright";
import { rm, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "./fixture";
import { startHost } from "../packages/host";
const project = await fixture();
const shots = process.argv[2];
if (shots) await mkdir(shots, { recursive: true });
assert.equal(Bun.spawnSync(["git", "init", "-q"], { cwd: project.root }).exitCode, 0);
const file = join(project.root, "src/search.ts");
const before = await Bun.file(file).text();
const host = startHost({
  ...project,
  assets: resolve("dist"),
  run: async (input, emit) => {
    assert.equal(input.access, "workspace-write");
    await Bun.write(
      file,
      before
        .replace("limit = 10", "limit = 20")
        .replace("query: string;", "// Normalized before matching\n  query: string; // User input"),
    );
    emit({
      type: "tool",
      value: {
        id: "edit",
        name: "Edit",
        status: "completed",
        changes: [{ kind: "update", path: "src/search.ts" }],
      },
    });
    emit({ type: "text", value: "Updated the search defaults." });
  },
});
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1550, height: 824 } });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(5000);
  const capture = async (name: string) => {
    if (shots) {
      await page.waitForTimeout(200);
      await page.screenshot({ path: join(shots, name + ".png") });
    }
  };
  await page.route("**/api/init", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: { ...(await response.json()), providers: { codex: true, claude: true } },
    });
  });
  await page.goto(host.url);
  const title = (name: string) => page.getByTitle(name, { exact: true });
  const click = (name: string) => page.getByRole("button", { name, exact: true }).click();
  await title("Permissions").click();
  await page.getByRole("button", { name: /Workspace write/ }).click();
  await page.getByLabel("Message agent").fill("Increase the default limit and document normalization.");
  await title("Send message").click();
  await click("Allow once");
  await page.getByText("Updated the search defaults.", { exact: true }).waitFor();
  await page.locator(".chat-log article").last().hover();
  await title("Review turn").last().click();
  await page.getByLabel("Changed file").waitFor();
  for (const panel of await page.locator(".review-comparison pre").all()) {
    const highlights = await panel.locator("mark").allTextContents();
    assert.equal(highlights.length, 2);
    assert.ok(!highlights.join("").includes("function searchProjects"));
  }
  const comparison = page.locator(".review-comparison pre");
  assert.equal(await comparison.count(), 2);
  const y = await comparison.evaluateAll((panels) =>
    panels.map((p) => p.querySelectorAll("mark")[1].getBoundingClientRect().top),
  );
  assert.equal(y[0], y[1]);
  const numbers = await comparison.evaluateAll((panels) =>
    panels.map((p) => p.querySelectorAll("mark")[1].previousElementSibling!.textContent),
  );
  assert.deepEqual(numbers, ["12", "13"]);
  await capture("history");
  await comparison
    .first()
    .getByRole("button", { name: /unchanged lines/ })
    .click();
  await comparison
    .first()
    .getByText(/function matches/)
    .waitFor();
  await comparison.first().evaluate((p) => (p.scrollTop = 90));
  await page.waitForFunction(() => {
    const panes = document.querySelectorAll(".review-comparison pre");
    return panes[0].scrollTop === 90 && panes[1].scrollTop === 90;
  });
  await capture("expanded");
  assert.notEqual(await Bun.file(file).text(), before);
  await click("Restore file");
  await page.getByRole("alertdialog").getByRole("button", { name: "Restore file" }).click();
  await page.getByText("Restored src/search.ts").waitFor();
  assert.equal(await Bun.file(file).text(), before);
  await title("Close history").click();
  const input = page.locator(".we-input");
  await page.waitForFunction(
    (text) => (document.querySelector(".we-input") as HTMLTextAreaElement)?.value === text,
    before,
  );
  await input.press("Control+Home");
  await page.keyboard.insertText("// Local edit\n");
  await Bun.write(file, "// External edit\n" + before);
  await input.press("Control+s");
  await page.getByRole("dialog", { name: "Save conflict" }).waitFor();
  await capture("conflict");
  await click("Overwrite disk version");
  await Bun.write(file, "// Newer edit\n" + before);
  await click("Overwrite");
  await page.getByText(/file changed again/).waitFor();
  assert.equal(await Bun.file(file).text(), "// Newer edit\n" + before);
  await click("Overwrite disk version");
  await click("Overwrite");
  await page.locator(".tab .dot").waitFor({ state: "detached" });
  assert.equal(await Bun.file(file).text(), "// Local edit\n" + before);
  await page.keyboard.press("Control+p");
  await page.getByRole("combobox").fill("Turn history");
  await page.keyboard.press("Enter");
  await click("Restore file");
  await page.getByRole("alertdialog").getByRole("button", { name: "Restore file" }).click();
  await page.getByRole("alert").filter({ hasText: "Conflict" }).waitFor();
  assert.equal(await Bun.file(file).text(), "// Local edit\n" + before);
  assert.deepEqual(errors, []);
  console.log("Turn review, restore, conflict comparison, guarded overwrite and stale restore passed.");
} finally {
  await browser.close();
  host.close();
  await rm(project.profile, { recursive: true, force: true });
}
