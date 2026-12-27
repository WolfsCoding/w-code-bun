// Writes a review guide in the real app and reads it. See pullPage.ts. The text comes from the
// stand-in for the provider CLIs, so no model is called.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { generateTextWith } from "@w-code/agents/textGeneration";
import { fakePull, sha } from "@w-code/testing/fakeGithub";
import { pullPage } from "@w-code/testing/pullPage";
import { draftOf, tip } from "@w-code/testing/ui";

const fake = resolve(import.meta.dir, "../../../../../packages/agents/src/fixtures/fake-cli.ts");
const pull = {
  ...fakePull(284, "Make project search match names and tags"),
  threads: [
    { path: "src/search.ts", line: 11, comments: [{ author: "kai", body: "Nice", minutes: 5 }] },
  ],
};
const prompts: string[] = [];
const models: string[] = [];
let mode = "hang";
let asked = Promise.withResolvers<void>();

await pullPage(
  [pull, fakePull(279, "Another change")],
  async ({ page, detail, open, tab, refresh, shot }) => {
    const guide = detail.locator(".pr-guide");
    const button = (name: string) => guide.getByRole("button", { name, exact: true });
    await open(284);
    assert.equal(await detail.getByRole("button", { name: "Guide", exact: true }).count(), 0);
    await page.keyboard.press("Control+,");
    await page.getByRole("button", { name: "Source control & issues", exact: true }).click();
    await page.getByLabel("Review guides", { exact: true }).click();
    await page.keyboard.press("Escape");
    await tab("Guide");
    await shot("guide-empty");

    // Writing goes on while another pull request is open, and can be stopped.
    await button("Write guide").click();
    await asked.promise;
    await open(279);
    await tab("Guide");
    await button("Write guide").waitFor();
    await open(284);
    await tab("Guide");
    await guide.getByRole("status").waitFor();
    await button("Stop").click();
    await button("Write guide").waitFor();

    mode = "crash";
    await button("Write guide").click();
    await guide.getByRole("alert").getByText("Codex: boom").waitFor();

    mode = "text";
    await button("Write guide").click();
    await guide.getByRole("heading", { name: "Search compares without case" }).waitFor();
    assert.equal(await guide.getByRole("alert").count(), 0);
    assert.match(prompts.at(-1)!, /^10 \+ {2}return project\.name\.toLowerCase/m);
    await guide.getByText("Stop 1 of 2").waitFor();
    await guide.getByText("A product call").waitFor();
    await guide.getByText("Line 11: Any tag is enough").waitFor();
    assert.equal(await guide.getByText("Nowhere").count(), 0);
    // The code is the diff itself, with its threads and a comment button on each line.
    await guide.getByText("Nice", { exact: true }).waitFor();
    await guide
      .locator('.patch-line[data-sign="-"]')
      .getByText("return project.name.includes(term);")
      .waitFor();
    await shot("guide");
    await guide.getByRole("button", { name: "Comment on line 10", exact: true }).click();
    await guide.getByRole("textbox", { name: "Comment on line 10" }).fill("Why lower case?");
    await button("Add to review").click();
    await guide.getByText("Why lower case?").waitFor();

    await guide.getByRole("button", { name: /^Next: A test holds/ }).click();
    await guide.getByRole("heading", { name: "A test holds the new behavior" }).waitFor();
    await guide.getByText("One new test").waitFor();
    await shot("guide-files");
    // A file opens where it is in the whole diff.
    await button("src/search.test.ts").click();
    await detail
      .getByRole("article", { name: "src/search.test.ts" })
      .getByRole("button", { name: "src/search.test.ts", expanded: true })
      .waitFor();
    await tab("Guide");
    await guide.getByText("Stop 2 of 2").waitFor();
    await tip(guide, "Stops").click();
    await shot("guide-stops");
    await page
      .locator(".pr-menu:popover-open")
      .getByRole("button", { name: /Search compares/ })
      .click();
    await guide.getByText("Stop 1 of 2").waitFor();

    // After new commits it stays readable, but nothing new can be written on its old lines. The
    // pending comment names one of them, so it leaves with the old guide.
    pull.sha = sha("f0");
    await refresh();
    await guide.getByText("New commits arrived since this guide was written.").waitFor();
    assert.equal(await guide.getByRole("button", { name: /^Comment on line/ }).count(), 0);
    assert.equal(await guide.getByText("Why lower case?").count(), 1);
    await shot("guide-outdated");
    await button("Rewrite guide").click();
    await guide.getByText("New commits arrived").waitFor({ state: "detached" });
    assert.equal(await guide.getByText("Why lower case?").count(), 0);

    // Guides can have a model and instructions of their own.
    await page.keyboard.press("Control+,");
    const settings = page.getByRole("dialog", { name: "Settings" });
    const field = (name: string) => settings.getByLabel(name, { exact: true });
    await settings.getByRole("button", { name: "Source control & issues", exact: true }).click();
    await field("Use a separate review guide model").click();
    await field("Review guide model").click();
    await page.getByLabel("Search models...").fill("claude-haiku-5-5");
    await page
      .getByRole("option", { name: /claude-haiku-5-5/i })
      .first()
      .click();
    const saved = page.waitForResponse((response) => response.url().endsWith("/api/preferences"));
    await field("Review guide instructions").fill("Show the tests first.");
    await field("Review guide instructions").blur();
    await saved;
    await field("Review guide instructions").scrollIntoViewIfNeeded();
    await shot("guide-settings");
    await page.setViewportSize({ width: 560, height: 824 });
    await shot("guide-settings-narrow");
    await page.setViewportSize({ width: 1550, height: 824 });
    await page.keyboard.press("Escape");
    await settings.waitFor({ state: "detached" });
    asked = Promise.withResolvers<void>();
    await button("Rewrite guide").click();
    await asked.promise;
    await button("Rewrite guide").waitFor();
    assert.equal(models[0], "codex gpt-6-luna");
    assert.equal(models.at(-1), "claude claude-haiku-5-5");
    assert.match(prompts.at(-1)!, /\nShow the tests first\.\n/);

    // It is saved with the app's data.
    await page.reload();
    await page
      .getByRole("navigation", { name: "Pages" })
      .getByRole("button", { name: "Pull Requests", exact: true })
      .click();
    await open(284);
    await tab("Guide");
    await button("Why are tags not indexed?").click();
    const composer = page.getByLabel("Message agent");
    await composer.waitFor();
    assert.match(await draftOf(composer), /^Why are tags not indexed\?\n\n.*pull\/284/);
  },
  {
    generate(request) {
      prompts.push(request.prompt);
      models.push(request.provider + " " + request.model);
      const answer = generateTextWith(request, [process.execPath, fake, request.provider, mode]);
      asked.resolve();
      return answer;
    },
  },
);
console.log("Review guides: passed.");
