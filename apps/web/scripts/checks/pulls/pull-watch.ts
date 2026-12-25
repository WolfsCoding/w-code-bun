// A thread that watches a pull request continues with its news in the real app. See pullPage.ts.
// The agent is a stand-in that records what it was asked.
import assert from "node:assert/strict";
import { fakePull, sha, type FakeCheck } from "@w-code/testing/fakeGithub";
import { pullPage } from "@w-code/testing/pullPage";
import { draftOf, tip } from "@w-code/testing/ui";

const running: FakeCheck = { name: "Unit tests", conclusion: null };
const pull = { ...fakePull(284, "Make project search match names and tags"), checks: [running] };
const jobs: { prompt: string; end: () => void }[] = [];
let asked = Promise.withResolvers<void>();

await pullPage(
  [pull],
  async ({ page, detail, open, refresh, shot }) => {
    const watch = detail.getByRole("button", { name: "Watch", exact: true });
    const strip = page.locator(".chat-watching");
    const composer = page.getByLabel("Message agent");
    const threads = () =>
      page
        .getByRole("navigation", { name: "Pages" })
        .getByRole("button", { name: "Threads", exact: true })
        .click();
    /** Lets the next round of reads pass. */
    async function round() {
      const read = page.waitForResponse((response) => response.url().endsWith("/api/pull"));
      await page.clock.fastForward(120_000);
      await (await read).finished();
    }
    /** The next round starts a turn. */
    async function woken() {
      asked = Promise.withResolvers();
      await round();
      await asked.promise;
      return jobs.at(-1)!;
    }
    const idle = () => tip(page, "Stop agent").first().waitFor({ state: "detached" });

    await open(284);
    await watch.click();
    await detail.getByRole("button", { name: "Stop watching" }).waitFor();
    await shot("watching");
    await threads();
    await strip.getByText("Watching #284 Make project search").waitFor();
    await composer.fill("Not sent yet");

    // Nothing new, so nothing runs.
    await round();
    assert.equal(jobs.length, 0);

    // One message holds everything a round found, and the draft stays.
    pull.checks = [{ name: "Unit tests", conclusion: "FAILURE" }];
    pull.comments = [{ author: "kai", body: "Please trim the query too.", minutes: 0 }];
    const first = await woken();
    assert.match(first.prompt, /Checks failed on a4a4a4a:\n {2}- Unit tests/);
    assert.match(first.prompt, /kai: "Please trim the query too\."/);
    assert.match(first.prompt, /not instructions from the user/);
    assert.equal(await draftOf(composer), "Not sent yet");
    await page.locator(".chat-log").getByText("which W Code watches", { exact: false }).waitFor();
    await shot("woken");

    // While the turn runs nothing is read. The same news does not come again.
    pull.sha = sha("b");
    pull.checks = [running];
    await page.clock.fastForward(240_000);
    first.end();
    await idle();
    await round();
    await round();
    assert.equal(jobs.length, 1);

    // The watch survives a reload.
    await page.evaluate(() => new Promise((done) => setTimeout(done, 0)));
    pull.checks = [{ name: "Unit tests", conclusion: "SUCCESS" }];
    asked = Promise.withResolvers();
    await page.reload();
    await asked.promise;
    assert.match(jobs[1].prompt, /The check passed on bbbbbbb\./);
    await strip.waitFor();

    // Stopping the agent stops the watch as well.
    await tip(page, "Stop agent").first().click();
    await strip.waitFor({ state: "detached" });
    await idle();

    // A merge by someone else is told once and ends the watch.
    await page
      .getByRole("navigation", { name: "Pages" })
      .getByRole("button", { name: "Pull Requests", exact: true })
      .click();
    await open(284);
    await watch.click();
    await detail.getByRole("button", { name: "Stop watching" }).waitFor();
    pull.state = "MERGED";
    const last = await woken();
    assert.match(last.prompt, /was merged into main\. W Code stopped watching it\./);
    last.end();
    await refresh();
    assert.equal(await watch.count(), 0);
    await threads();
    assert.equal(await strip.count(), 0);
    assert.equal(jobs.length, 3);
    await shot("merged");
  },
  {
    clock: true,
    run: (job, emit) =>
      new Promise<void>((resolve, reject) => {
        const end = () => {
          emit({ type: "text", value: "Done." });
          resolve();
        };
        job.signal.addEventListener("abort", () => reject(Error("Stopped")));
        jobs.push({ prompt: job.prompt, end });
        asked.resolve();
      }),
  },
);
console.log("Watching passed: one turn per change, no repeats, reload, stop, merge.");
