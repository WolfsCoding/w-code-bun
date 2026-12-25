// Hands problems of a pull request to an agent in the real app. See pullPage.ts.
import assert from "node:assert/strict";
import { fakePull } from "@w-code/testing/fakeGithub";
import { pullPage } from "@w-code/testing/pullPage";
import { draftOf } from "@w-code/testing/ui";

const reviewed = {
  ...fakePull(284, "Make project search match names and tags"),
  status: "DIRTY",
  checks: [
    { name: "Unit tests", conclusion: "FAILURE" },
    { name: "Build workbench", conclusion: "SUCCESS" },
  ],
  reviews: [
    { author: "lena", body: "Please cover tags in a test.", minutes: 40, state: "CHANGES_REQUESTED" },
  ],
  comments: [{ author: "kai", body: "Does this ship with the next release?", minutes: 30 }],
  threads: [
    {
      path: "src/search.ts",
      line: 10,
      comments: [{ author: "kai", body: "Trim the term first.", minutes: 20 }],
    },
  ],
};
const asked = Promise.withResolvers<string>();
const check = async (view: Parameters<Parameters<typeof pullPage>[1]>[0]) => {
  const { page, github, detail, actions, open, tab, button, shot } = view;
  const prompt = page.getByLabel("Message agent");
  const chips = page.locator(".chat-files");
  const pages = page.getByRole("navigation", { name: "Pages" });
  const pulls = pages.getByRole("button", { name: "Pull Requests", exact: true });
  const draft = () => draftOf(prompt);
  const card = detail.getByRole("region", { name: "Conversation on src/search.ts:10" });

  // No thread works on it yet, so a new one starts with what was found and says nothing by itself.
  await open(284);
  const run = detail.locator(".pr-run").filter({ hasText: "Unit tests" });
  assert.equal(await detail.locator(".pr-run").getByRole("button", { name: "Fix" }).count(), 1);
  await shot("handoff-summary");
  await run.getByRole("button", { name: "Fix" }).click();
  await prompt.waitFor();
  assert.match(await draft(), /Fix the failing check[^]*Unit tests \(https:/);
  assert.match(await draft(), /feat\/search-284/);
  await shot("handoff-check");

  // That thread is linked now, so the next finding joins its message.
  await pulls.click();
  await open(284);
  await tab("Timeline");
  assert.equal(await detail.getByRole("button", { name: "Fix", exact: true }).count(), 2);
  await shot("handoff-timeline");
  await card.getByRole("button", { name: "Fix", exact: true }).click();
  await chips.getByText("src/search.ts:10").waitFor();

  // Adding to the chat stays on the page. The same remark is not added twice.
  await pulls.click();
  await open(284);
  await tab("Timeline");
  const question = detail.locator(".pr-comment").filter({ hasText: "next release" });
  assert.equal(await question.getByRole("button", { name: "Fix", exact: true }).count(), 0);
  await question.getByRole("button", { name: "Add to chat" }).click();
  await page.getByText("Added to the message in", { exact: false }).waitFor();
  await question.getByRole("button", { name: "Add to chat" }).click();
  // Lines of the diff go along with what was written about them.
  await tab("Code");
  await detail.getByRole("button", { name: "Comment on line 11" }).first().click();
  await detail.getByRole("textbox", { name: "Comment on line 11" }).fill("Is this fast enough?");
  await shot("handoff-lines");
  await detail.getByRole("button", { name: "Add to chat" }).last().click();
  await detail.getByRole("textbox", { name: "Comment on line 11" }).waitFor({ state: "detached" });
  await pages.getByRole("button", { name: "Threads", exact: true }).click();
  await chips.getByText("src/search.ts:11").waitFor();
  assert.equal(await chips.locator(".chat-file").count(), 3);
  await shot("handoff-chat");

  // Everything at once, and the conflicts.
  await pulls.click();
  await open(284);
  await button("Resolve conflicts").waitFor();
  await detail.getByRole("button", { name: "Manage in Thread" }).click();
  await shot("handoff-menu");
  await page.locator(".pr-menu:popover-open").getByText("Fix all 3 findings").click();
  await prompt.waitFor();
  await pulls.click();
  await open(284);
  await button("Resolve conflicts").click();
  await prompt.press("Enter");
  const sent = await asked.promise;
  for (const part of [
    "Fix the failing check quoted below.",
    "Fix the review finding attached",
    "Fix the open findings",
    "Resolve the conflicts of this pull request with its base branch `main`",
    "Comment on src/search.ts:10",
    "kai: Does this ship with the next release?",
    "+    || project.tags.some(",
    "Is this fast enough?",
  ])
    assert(sent.includes(part), part + " is missing in:\n" + sent);
  // Which pull request it is about is said once.
  assert.equal(sent.split("This is about pull request #284").length, 2);

  // A pull request without problems offers none of it.
  await pulls.click();
  await open(283);
  assert.equal(await actions.getByRole("button", { name: "Resolve conflicts" }).count(), 0);
  assert.equal(await detail.getByRole("button", { name: "Fix", exact: true }).count(), 0);
  assert.equal(github.writes.length, 0);
};
await pullPage([reviewed, fakePull(283, "Keep focus")], check, {
  run: async ({ prompt }, emit) => {
    asked.resolve(prompt);
    emit({ type: "text", value: "Done." });
  },
});
console.log("Verified fixing one finding or all, conflicts, and remarks and lines in the chat.");
