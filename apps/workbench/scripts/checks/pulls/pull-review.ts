// Comments on, replies in and reviews pull requests in the real app. See pullPage.ts.
import assert from "node:assert/strict";
import { fakePull, sha } from "@w-code/testing/fakeGithub";
import { pullPage } from "@w-code/testing/pullPage";

const own = fakePull(284, "Make project search match names and tags");
const other = {
  ...fakePull(283, "Keep keyboard focus on the active result", "kai"),
  comments: [{ author: "kai", body: "Ready for another look.", minutes: 90 }],
  threads: [
    {
      path: "src/search.ts",
      line: 11,
      comments: [{ author: "lena", body: "Should this trim the term first?", minutes: 60 }],
    },
    {
      path: "src/search.ts",
      line: null,
      resolved: true,
      comments: [{ author: "lena", body: "This name is misleading.", minutes: 200 }],
    },
  ],
};

await pullPage(
  [own, other],
  async ({ page, github, detail, button, last, open, tab, refresh, shot }) => {
    const field = (name: string) => page.getByRole("textbox", { name, exact: true });
    const press = (name: string) => page.getByRole("button", { name, exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Review #283" });
    await open(283);
    await tab("Timeline");
    await detail.getByText("Should this trim the term first?").waitFor();
    assert.equal(await detail.getByText("This name is misleading.").count(), 0, "Resolved ones fold");

    // A refused comment keeps its text and shows why.
    await field("Leave a comment").fill("I will look **today**.");
    github.refuse("addComment", "Interaction on this pull request is limited to collaborators.");
    await press("Comment");
    await detail.getByRole("alert").getByText("limited to collaborators").waitFor();
    assert.equal(await field("Leave a comment").inputValue(), "I will look **today**.");
    github.refuse("addComment");
    // It also outlives a reload of the page.
    await page.reload();
    const nav = page.getByRole("navigation", { name: "Pages" });
    await nav.getByRole("button", { name: "Pull Requests", exact: true }).click();
    await open(283);
    await tab("Timeline");
    assert.equal(await field("Leave a comment").inputValue(), "I will look **today**.");
    await field("Leave a comment").press("Control+Enter");
    await detail.locator(".pr-markdown strong", { hasText: "today" }).waitFor();
    assert.deepEqual(last(), {
      name: "addComment",
      input: { subjectId: "PR_283", body: "I will look **today**." },
    });
    assert.equal(await field("Leave a comment").inputValue(), "");
    await shot("timeline");

    // Reply and resolve, next to the line.
    await tab("Code");
    const thread = detail.getByRole("region", { name: "Conversation on src/search.ts:11" });
    await thread.getByRole("button", { name: "Reply" }).click();
    await field("Reply to this conversation").press("Escape");
    await thread.getByRole("button", { name: "Reply" }).click();
    await field("Reply to this conversation").fill("It is trimmed by the caller.");
    await thread.getByRole("button", { name: "Reply" }).click();
    await thread.getByText("Open · 2 comments").waitFor();
    assert.equal(last()?.name, "addPullRequestReviewThreadReply");
    await thread.getByRole("button", { name: "Resolve" }).click();
    await thread.getByText("Resolved · 2 comments").waitFor();
    assert.deepEqual(last(), { name: "resolveReviewThread", input: { threadId: "T_283_0" } });
    await thread.getByRole("button", { name: "Unresolve" }).click();
    await thread.getByText("It is trimmed by the caller.").waitFor();

    // A viewed file folds, here and on GitHub.
    const file = detail.getByRole("article", { name: "src/search.test.ts" });
    const folded = file.getByRole("button", { name: "src/search.test.ts", expanded: false });
    const unfolded = file.getByRole("button", { name: "src/search.test.ts", expanded: true });
    const checkbox = (path: string) => detail.getByRole("checkbox", { name: "Viewed " + path });
    await detail.getByText("0 of 2 files viewed").waitFor();
    // The box answers at once, before GitHub does.
    const sent = page.waitForResponse((response) => response.url().endsWith("/api/pullAction"));
    await checkbox("src/search.test.ts").check();
    await detail.getByText("1 of 2 files viewed").waitFor();
    await sent;
    await folded.waitFor();
    github.refuse("markFileAsViewed", "Something went wrong.");
    // The box falls back by itself, so check() would not see it stay checked.
    await checkbox("src/search.ts").click();
    await detail.getByRole("alert").getByText("Something went wrong.").waitFor();
    assert.equal(await checkbox("src/search.ts").isChecked(), false);
    github.refuse("markFileAsViewed");
    const again = page.waitForResponse((response) => response.url().endsWith("/api/pullAction"));
    await checkbox("src/search.ts").check();
    await detail.getByText("2 of 2 files viewed").waitFor();
    await again;
    assert.deepEqual(last(), {
      name: "markFileAsViewed",
      input: { pullRequestId: "PR_283", path: "src/search.ts" },
    });
    await shot("viewed");
    const undone = page.waitForResponse((response) => response.url().endsWith("/api/pullAction"));
    await checkbox("src/search.ts").uncheck();
    await detail.getByText("1 of 2 files viewed").waitFor();
    await undone;
    assert.equal(last()?.name, "unmarkFileAsViewed");
    // GitHub takes the mark back when a push changes the file.
    github.find(283).viewed["src/search.test.ts"] = "DISMISSED";
    github.find(283).sha = sha("b");
    await refresh();
    await file.getByText("Changed", { exact: true }).waitFor();
    await unfolded.waitFor();

    // Line comments wait for the review.
    const writes = github.writes.length;
    await detail.getByRole("button", { name: "Comment on removed line 10" }).click();
    await field("Comment on line 10").fill("Keep the old signature.");
    await press("Add to review");
    await detail.getByRole("button", { name: "Comment on line 12", exact: true }).click();
    await field("Comment on line 12").fill("Tags can be missing here.");
    await shot("line-comment");
    await press("Add to review");
    await detail.getByRole("region", { name: "Pending comment on src/search.ts:12" }).waitFor();
    assert.equal(github.writes.length, writes);

    // After a push they still belong to the commit they were written on.
    const reviewed = github.find(283).sha;
    github.find(283).sha = sha("c");
    await refresh();
    await detail
      .getByText("Your pending comments are on an earlier commit.", { exact: false })
      .waitFor();
    assert.equal(await detail.getByRole("button", { name: /^Comment on/ }).count(), 0);
    await button("Review · 2").click();
    await dialog
      .getByText("Your comments are on commit " + reviewed.slice(0, 7), { exact: false })
      .waitFor();
    await field("Review summary").fill("Nearly there.");
    await dialog.getByRole("radio", { name: "Request changes" }).check();
    await shot("review");
    github.refuse("addPullRequestReview", "Line could not be resolved");
    await press("Submit review");
    await dialog.getByRole("alert").getByText("Line could not be resolved").waitFor();
    github.refuse("addPullRequestReview");
    await press("Submit review");
    await dialog.waitFor({ state: "detached" });
    assert.deepEqual(last(), {
      name: "addPullRequestReview",
      input: {
        pullRequestId: "PR_283",
        commitOID: reviewed,
        event: "REQUEST_CHANGES",
        body: "Nearly there.",
        threads: [
          { path: "src/search.ts", line: 10, side: "LEFT", body: "Keep the old signature." },
          { path: "src/search.ts", line: 12, side: "RIGHT", body: "Tags can be missing here." },
        ],
      },
    });
    await detail.getByRole("region", { name: "Conversation on src/search.ts:12" }).waitFor();
    await button("Review").waitFor();
    await tab("Timeline");
    await detail.getByLabel("Changes requested").first().waitFor();

    // An approval needs no words. Nobody approves their own work.
    await button("Review").click();
    assert(await page.getByRole("button", { name: "Submit review" }).isDisabled());
    await dialog.getByRole("radio", { name: "Approve" }).check();
    await press("Submit review");
    await dialog.waitFor({ state: "detached" });
    assert.deepEqual(last()?.input, {
      pullRequestId: "PR_283",
      commitOID: sha("c"),
      event: "APPROVE",
      threads: [],
    });
    await open(284);
    await button("Review").click();
    const radios = page.getByRole("dialog", { name: "Review #284" }).getByRole("radio");
    assert.equal(await radios.count(), 1);
    await press("Cancel");
  },
);
console.log("Verified comments, replies, resolving, line comments and reviews.");
