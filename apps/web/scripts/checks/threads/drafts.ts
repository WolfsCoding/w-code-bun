// Run after build:web. A thread that was only written is listed once it is left, by what it says and
// with its pen first. Its row is discarded with a way back, and sending it makes it a thread.
import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import { fixture } from "@w-code/testing/fixture";
import { repoPath } from "@w-code/testing/repo";
import { draftOf } from "@w-code/testing/ui";

const project = await fixture();
const host = startHost({
  ...project,
  assets: repoPath("dist"),
  run: async (_, emit) => emit({ type: "text", value: "Compared." }),
});
const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport: { width: 1450, height: 850 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(6000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(host.url);
  const bar = page.locator(".threadbar");
  const drafts = bar.locator('[data-section="Draft"]');
  const composer = page.getByLabel("Message agent");
  const open = (name: string) => bar.getByRole("button", { name, exact: true }).click();
  const saved = (text: string) =>
    page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/persist") && !!response.request().postData()?.includes(text),
    );

  await open("Improve project search");
  await page.keyboard.press("Control+n");
  const kept = saved("Compare the sidebars");
  await composer.fill("Compare the sidebars\nand list what is missing");
  await kept;
  assert.equal(await drafts.count(), 0);

  await open("Improve project search");
  assert.deepEqual(
    (await drafts.innerText())
      .split(/\s*\n\s*/)
      .filter(Boolean)
      .slice(-2),
    ["orbit", "Compare the sidebars"],
  );
  const pen = (await drafts.getByLabel("Unsent draft").boundingBox())!;
  const name = (await drafts.getByText("orbit", { exact: true }).boundingBox())!;
  assert(pen.x + pen.width <= name.x);
  assert.equal(await bar.locator(".tb-row").first().getAttribute("data-section"), "Draft");

  // Opened again it keeps its row, and what is typed then shows once it is left.
  await open("Compare the sidebars");
  await bar.locator('.current[data-section="Draft"]').waitFor();
  await composer.fill("Compare both sidebars");
  await open("Improve project search");
  await bar.getByRole("button", { name: "Compare both sidebars", exact: true }).waitFor();

  await drafts.hover();
  await drafts.getByLabel("Discard Draft").click();
  await drafts.waitFor({ state: "detached" });
  await bar.getByRole("button", { name: "Undo", exact: true }).click();
  await open("Compare both sidebars");
  assert.equal(await draftOf(composer), "Compare both sidebars");

  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.locator(".answer", { hasText: "Compared." }).waitFor();
  assert.equal(await drafts.count(), 0);
  assert.equal(await bar.locator(".current").getAttribute("data-section"), "Active");
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true });
}
console.log("Drafts passed");
