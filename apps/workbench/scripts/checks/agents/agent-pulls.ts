// Run after build:web. An agent works on pull requests with W Code's own tools in the running
// workbench: it reads and reruns checks, watches, reviews, answers, edits and merges.
// The agent is scripted and GitHub is in memory. See pullPage.ts.
import assert from "node:assert/strict";
import { fakePull, sha, viewer } from "@w-code/testing/fakeGithub";
import { pullPage } from "@w-code/testing/pullPage";
import { scriptedAgent } from "@w-code/testing/agentFixture";
import { tip } from "@w-code/testing/ui";

const mine = fakePull(284, "Make project search match names and tags");
mine.checks = [
  { name: "Lint", conclusion: "SUCCESS" },
  {
    name: "Unit tests",
    conclusion: "FAILURE",
    log: "2026-07-01T10:00:00.1Z search.test.ts\n2026-07-01T10:00:01.1Z \x1b[31mexpected 2, got 3\x1b[0m\n",
  },
];
mine.threads = [
  {
    ...{ path: "src/search.ts", line: 11 },
    comments: [{ author: "kai", body: "Trim the query?", minutes: 9 }],
  },
];
const opened = fakePull(285, "Add tags to projects");
const theirs = fakePull(286, "Speed up the map", "kai");
const agent = scriptedAgent();

await pullPage(
  [mine, opened, theirs],
  async ({ page, github, shot }) => {
    const composer = page.getByLabel("Message agent");
    const chat = page.locator(".chat-log");
    const strip = page.locator(".chat-watching");
    const card = page.getByRole("group", { name: "Approval required" });
    const rowOf = (title: string) => page.locator(".threadbar [data-thread]").filter({ hasText: title });
    const row = rowOf("Improve project search");
    const other = rowOf("Refine dark mode");
    async function access(name: string) {
      await page.keyboard.press("Control+Shift+A");
      await page.getByRole("menuitemradio", { name, exact: true }).click();
    }
    /** Sends lines to the scripted agent and waits for the last thing it says. */
    async function send(said: string, ...lines: string[]) {
      await composer.fill([...lines, "SAY " + said].join("\n"));
      await tip(page, "Send message").click();
      if (lines.length) await chat.getByText(said, { exact: true }).waitFor();
    }
    const call = (tool: string, args: object) => `CALL ${tool} ${JSON.stringify(args)}`;
    const calls = () => github.writes.map((write) => write.name);

    await page
      .getByRole("navigation", { name: "Pages" })
      .getByRole("button", { name: "Threads", exact: true })
      .click();
    await row.locator(".tb-open").click();
    await access("Full access");
    const said = "The tests run again, and I watch them.";
    await send(
      said,
      call("read_check_logs", { number: 284 }),
      call("rerun_checks", { number: 284 }),
      call("watch_pull_request", { number: 284 }),
    );
    assert.match(agent.answers[0].text, /search\.test\.ts\\nexpected 2, got 3"/);
    assert.deepEqual(calls(), ["POST actions/runs/284/rerun-failed-jobs"]);
    await strip.getByText("Watching #284 Make project search").waitFor();
    await row.getByText("#284").waitFor();
    await shot("watching");

    // One that a command opened links itself, and one the command only read does not.
    await other.locator(".tb-open").click();
    const address = "https://github.com/northstar/orbit/pull/";
    await send("It is open.", `RAN gh pr view 286 --json url => ${address}286`);
    await send("Tags are proposed.", `RAN git push && gh pr create --fill => ${address}285`);
    await other.getByText("#285").waitFor();
    await shot("created");
    await access("Full access");
    await send("It is off the thread.", call("unlink_pull_requests", { pulls: ["#285"] }));
    await other.getByText("#285").waitFor({ state: "detached" });
    assert.equal(await other.getByText("#286").count(), 0);
    await row.locator(".tb-open").click();

    await send(
      "I answered and reviewed.",
      call("respond_to_pull_request", { number: 284, thread: "T_284_0", body: "Done.", resolved: true }),
      call("update_pull_request", { number: 284, title: "Match tags in search", addLabels: ["search"] }),
      call("review_pull_request", {
        ...{ number: 286, verdict: "approve", sha: theirs.sha, body: "Fast." },
        comments: [{ path: "src/search.ts", line: 11, body: "Nice." }],
      }),
    );
    assert.deepEqual(
      agent.answers.filter((answer) => answer.isError),
      [],
    );
    assert.equal(mine.threads[0].resolved, true);
    assert.equal(mine.threads[0].comments.at(-1)!.author, viewer);
    assert.equal(mine.title, "Match tags in search");
    assert.deepEqual(mine.labels, ["search"]);
    assert.equal(theirs.reviews[0].state, "APPROVED");
    assert.equal(theirs.threads[0].path, "src/search.ts");
    await strip.getByText("Watching #284 Match tags in search").waitFor();

    // Auto asks before anything leaves W Code. A stale commit is refused without asking.
    await access("Auto");
    await send("Moved on.", call("merge_pull_request", { number: 284, sha: sha("c") }));
    assert.match(agent.answers.at(-1)!.text, /Read it again first/);
    const merge = call("merge_pull_request", { number: 284, sha: mine.sha });
    await composer.fill(merge + "\nSAY It is merged.");
    await tip(page, "Send message").click();
    await card.getByText("merge_pull_request").first().waitFor();
    assert.equal(mine.state, "OPEN");
    await shot("approval");
    await card.getByRole("button", { name: "Approve" }).click();
    await chat.getByText("It is merged.", { exact: true }).waitFor();
    assert.equal(mine.state, "MERGED");
    // The agent merged it itself, so the watch is over without a message.
    await strip.waitFor({ state: "detached" });

    await page.emulateMedia({ colorScheme: "dark" });
    await shot("merged-dark");
    await page.reload();
    await row.getByText("#284").waitFor();
    assert.equal(await strip.count(), 0);
  },
  { run: agent.run },
).catch((error) => {
  console.log(agent.answers.slice(-4));
  throw error;
});
console.log("Agent pull requests verified.");
