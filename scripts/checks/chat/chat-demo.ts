import { chromium } from "playwright";
import { join, resolve } from "node:path";
import { mkdir, readFile, realpath, rm } from "node:fs/promises";
import assert from "node:assert/strict";
import { Database } from "bun:sqlite";
import { startHost, type HostOptions } from "../../../packages/host";
import { runAgentWith } from "../../../packages/agents";
import { buildArgs } from "../../../packages/agents/fixtures/args";
import { claudeStep, codexStep } from "../../../packages/agents/activity";
import { permission, type AgentQuestion } from "../../../packages/agents/requests";
import { workDuration } from "../../../apps/workbench/chat/work";
import { fixture } from "../../fixtures/fixture";
import { draftOf, tip } from "../../fixtures/ui";
import type { Job, State, Message } from "../../../packages/protocol";

const project = await fixture();
await mkdir(join(project.root, ".agents/skills/search"), { recursive: true });
await Bun.write(join(project.root, ".agents/skills/search/SKILL.md"), "Check search behavior.");
await mkdir(join(project.profile, "shared"));
const shared = await realpath(join(project.profile, "shared"));
const secrets = ["typed-secret-value", "ghp_" + "aB3dEFgh".repeat(4) + "aB3d"];
const shots = process.argv[2];
if (shots) await mkdir(shots, { recursive: true });
const calls: Job[] = [];
const reason = "How should search handle extra spaces?";
const explanation = "Trim the query before matching.";
const echo = "List the search fields";
const textOnly = "Project names and tags.";
const noActivity = "Return only the field count";
const codexPrompt = "Check the field list";
const codexFollowUp = "Which fields are searchable?";
const emptyPrompt = "Return no content";
const toolsOnly = "Run the search tests without a summary";
const failAfterText = "Explain the search test results";
const firstPrompt = "Can you make search ignore case and extra spaces? Include tags in the results too.";
const stopCommand = "Simulate stop during a command";
const failCommand = "Simulate failure during a command";
const assertion = "Fixture assertion failed";
const stopLikeError = "Report a provider error that looks like a stop";
const unfinishedTool = "Summarize without a final tool event";
const parallelTools = "Check the project and read both search files in parallel";
const parallelFailure = "Read notes and ask before running tests";
const lateFailure = "Report two checks around the answer";
const onlyLateFailure = "Report a check after replying";
const firstReport = "The search list is ready.";
const loneFailure = "Run a single check";
const reportBeforeLint = "Report before lint";
const progressPrompt = "Check both search files in order";
const commentaryOnly = "Report progress without a final answer";
const commentaryError = "Fail during progress";
const commentaryStop = "Stop during progress";
const betweenReads = "Check both fields";
const questionsPrompt = "Choose search options";
const skipQuestions = "Skip the selection";
const stopQuestions = "Stop during selection";
const keptDraft = "Keep this question draft";
const consentPrompt = "Request two separate decisions";
const cancelPrompt = "Pause for a decision";
const decisions: boolean[] = [];
// Each rewind turn writes these files. The provider's message id is "head-" plus the request number.
const rewindTurns: [prompt: string, files: Record<string, string>][] = [
  ["Outline the release", {}],
  ["Start the release notes", { "notes.md": "one" }],
  ["Tag the project type", { "notes.md": "two", "src/project.ts": "export type Project = {};\n" }],
  ["Add the changelog", { "notes.md": "three", "CHANGELOG.md": "# Changes\n" }],
  ["List the release steps", { "notes.md": "four" }],
  ["Number the release steps", { "notes.md": "five" }],
  ["Describe the old session", {}],
  ["Describe the next release", {}],
  ["Summarize the release", {}],
  ["Check the release branch", {}],
  ["Run the release script", {}],
];
const rewindHold = rewindTurns[3][0];
const rewindLegacy = rewindTurns[6][0];
// The provider starts and exits before it writes a message, or during a tool call.
const rewindExit = rewindTurns[9][0];
const rewindTool = rewindTurns[10][0];
const rewindFailure = "Provider exited with code 1";
const rewindArgs: string[][] = [];
const rewindSent: string[] = [];
const secondReport = "The search list is unchanged.";
const inspectPath = "Inspect src/search.ts";
const editPath = "Edit src/search.ts";
const editDiff = [
  "--- src/search.ts",
  "+++ src/search.ts",
  "@@ -1,1 +1,1 @@",
  "-const term = query;",
  "\\ No newline at end of file",
  "+const term = query.trim();",
  "\\ No newline at end of file",
  "",
].join("\n");
const queryPrompt = "What happens when the query is empty?";
const queryReply =
  "An empty query returns the first ten projects in their original order. You can change that with the `limit` option.";
let commandScenario: "empty" | "partial" | "completion" | "read" = "empty";
const firstReply =
  "I updated `searchProjects` in `src/search.ts`. It trims the query and checks both project names and tags, ignoring case.\n\nFor example, searching for `MAPS` now finds Atlas through its `maps` tag.";
let finish = () => {};
const options: HostOptions = {
  ...project,
  assets: resolve("dist"),
  run: async (input, emit) => {
    const { prompt, ask, signal } = input;
    const pause = () =>
      new Promise<void>((done) => {
        finish = done;
        signal.addEventListener("abort", () => done(), { once: true });
      });
    const rewindTurn = rewindTurns.find(([text]) => prompt.endsWith(text));
    if (rewindTurn) {
      rewindArgs.push(buildArgs(input));
      rewindSent.push(prompt);
      const head = "head-" + rewindArgs.length;
      emit({ type: "session", value: "rewind-session" });
      if (rewindTurn[0] === rewindExit) throw Error(rewindFailure);
      if (rewindTurn[0] === rewindTool) {
        emit({
          type: "tool",
          value: { id: "release", name: "Command", detail: "bun run release", status: "running" },
        });
        emit({ type: "cursor", value: head });
        throw Error(rewindFailure);
      }
      for (const [path, text] of Object.entries(rewindTurn[1]))
        await Bun.write(join(project.root, path), text);
      // Lists the file in the reply, so the demo can open it in the editor.
      if (rewindTurn[0] === rewindHold)
        emit({
          type: "tool",
          value: {
            id: "notes",
            name: "Edit",
            status: "completed",
            changes: [{ kind: "update", path: "notes.md" }],
          },
        });
      emit({ type: "text", value: "Rewind reply " + rewindArgs.length + "." });
      // A session from before message ids were recorded has none to resume at.
      if (rewindTurn[0] !== rewindLegacy) emit({ type: "cursor", value: head });
      if (rewindTurn[0] === rewindHold) await pause();
      return;
    }
    if (prompt.endsWith(stopLikeError)) {
      emit({ type: "text", value: "Checking the provider." });
      throw Error("Stopped");
    }
    if (prompt.endsWith(firstPrompt) || prompt.endsWith(queryPrompt)) {
      emit({ type: "text", value: prompt.endsWith(queryPrompt) ? queryReply : firstReply });
      return;
    }
    if (prompt.endsWith(stopCommand) || prompt.endsWith(failCommand)) {
      const fail = prompt.endsWith(failCommand);
      if (commandScenario === "read" || (commandScenario === "completion" && fail)) {
        const tools = new Map();
        const read = {
          type: "tool_use",
          id: fail ? "failed-test" : "running-test",
          name: "Read",
          input: { file_path: fail ? "notes.md" : "test.ts" },
        };
        emit({ type: "tool", value: claudeStep(read, tools)! });
        await Bun.sleep(fail ? 850 : 2000);
        emit({
          type: "tool",
          value: claudeStep(
            {
              type: "tool_result",
              tool_use_id: read.id,
              is_error: fail,
              content: fail ? assertion : "Fixture complete",
            },
            tools,
          )!,
        });
        await Bun.sleep(fail ? 250 : 5000);
        if (fail) throw Error(assertion);
        emit({ type: "text", value: "All checks passed." });
        await pause();
        return;
      }
      const command = { type: "commandExecution", id: "fixture-test", command: "bun test" };
      emit({ type: "tool", value: codexStep(command, false)! });
      if (prompt.endsWith(stopCommand)) {
        if (commandScenario === "completion") {
          await Bun.sleep(2000);
          emit({
            type: "tool",
            value: codexStep({ ...command, exitCode: 0, aggregatedOutput: "Fixture complete" }, true)!,
          });
          await Bun.sleep(5000);
          emit({ type: "text", value: "All checks passed." });
          await pause();
          return;
        }
        if (commandScenario === "partial") emit({ type: "text", value: "Checking the search tests." });
        await new Promise<void>((done) =>
          signal.addEventListener("abort", () => done(), { once: true }),
        );
        return;
      }
      emit({
        type: "tool",
        value: codexStep({ ...command, exitCode: 1, aggregatedOutput: assertion }, true)!,
      });
      if (commandScenario === "partial") emit({ type: "text", value: "The search tests cover tags." });
      throw Error(assertion);
    }
    if (prompt.endsWith(emptyPrompt)) return;
    if (prompt.endsWith(codexPrompt) || prompt.endsWith(codexFollowUp))
      return runAgentWith(input, emit, [
        process.execPath,
        resolve("packages/agents/fixtures/fake-cli.ts"),
        input.provider,
        "markers",
      ]);
    if (prompt.endsWith(noActivity)) {
      emit({ type: "text", value: "Two fields." });
      return;
    }
    emit({ type: "session", value: "test-session" });
    emit({ type: "status", value: "running" });
    if (prompt.endsWith(parallelTools)) {
      const tools = [
        { id: "test", name: "Command", detail: "bun test" },
        { id: "status", name: "Command", detail: "git status" },
        { id: "search", name: "Read", detail: "src/search.ts" },
        { id: "project", name: "Read", detail: "src/project.ts" },
      ];
      for (const tool of tools) emit({ type: "tool", value: { ...tool, status: "running" } });
      await pause();
      for (const batch of [[tools[0], tools[3]], [tools[2]], [tools[1]]]) {
        for (const tool of batch) emit({ type: "tool", value: { ...tool, status: "completed" } });
        await pause();
      }
      emit({ type: "text", value: "Both checks and both reads finished." });
    } else if (prompt.endsWith(inspectPath) || prompt.endsWith(editPath)) {
      // The ACP fixture supplies a diff without writing the workspace.
      const edit = prompt.endsWith(editPath);
      const tool = { id: "one", name: edit ? "Edit" : "Read", detail: "src/search.ts" };
      emit({ type: "tool", value: { ...tool, status: "running" } });
      await pause();
      emit({
        type: "tool",
        value: { ...tool, status: "completed", output: edit ? editDiff : undefined },
      });
      await pause();
      emit({
        type: "text",
        value: edit ? "I updated the search file." : "I inspected the search file.",
      });
    } else if (prompt.endsWith(parallelFailure)) {
      const read = { id: "read", name: "Read", detail: "notes.md" };
      const command = { id: "test", name: "Command", detail: "bun test" };
      emit({ type: "tool", value: { ...read, status: "running" } });
      emit({ type: "tool", value: { ...command, status: "running" } });
      const decision = await ask!(command);
      assert.equal(decision.allow, true);
      emit({ type: "tool", value: { ...read, status: "completed" } });
      emit({ type: "tool", value: { ...command, status: "failed", exitCode: 1, output: assertion } });
      await pause();
      throw Error(assertion);
    } else if (prompt.endsWith(lateFailure) || prompt.endsWith(onlyLateFailure)) {
      const early = { id: "early", name: "Command", detail: "bun test" };
      if (prompt.endsWith(lateFailure)) {
        emit({ type: "text", value: "Checking search.", startsMessage: true, commentary: true });
        emit({ type: "tool", value: { ...early, status: "running" } });
        emit({ type: "text", value: "\n\nThe search list is ready", startsMessage: true });
        emit({ type: "tool", value: { ...early, status: "failed", exitCode: 1 } });
      } else {
        emit({ type: "text", value: "The search list is unchanged", startsMessage: true });
      }
      emit({
        type: "tool",
        value: {
          id: "late",
          name: "Command",
          detail: "bun run lint",
          status: "failed",
          exitCode: 2,
          output: "Lint failed",
        },
      });
      // The final token is a delta. It must not move the answer past the failure.
      emit({ type: "text", value: "." });
      await pause();
    } else if (prompt.endsWith(loneFailure) || prompt.endsWith(reportBeforeLint)) {
      const lone = prompt.endsWith(loneFailure);
      if (!lone) {
        emit({
          type: "tool",
          value: { id: "read", name: "Read", detail: "notes.md", status: "completed" },
        });
        emit({ type: "text", value: firstReport, startsMessage: true });
        await pause();
      }
      emit({
        type: "tool",
        value: {
          id: "lint",
          name: "Command",
          detail: lone ? "bun test" : "bun run lint",
          status: "failed",
          exitCode: lone ? 1 : 2,
        },
      });
      await pause();
      if (lone) throw Error(assertion);
    } else if (prompt.endsWith(progressPrompt)) {
      emit({
        type: "tool",
        value: { id: "a", name: "Read", detail: "src/search.ts", status: "completed" },
      });
      emit({ type: "text", startsMessage: true, commentary: true, value: "Checking **tags**." });
      emit({ type: "text", startsMessage: true, value: "\n\nSearch is ready." });
      emit({ type: "text", startsMessage: true, commentary: true, value: "\n\nChecking names." });
      emit({
        type: "tool",
        value: { id: "b", name: "Read", detail: "src/project.ts", status: "completed" },
      });
      await pause();
      emit({ type: "text", startsMessage: true, value: "\n\nBoth fields match." });
    } else if (prompt.endsWith(betweenReads)) {
      emit({
        type: "tool",
        value: { id: "a", name: "Read", detail: "src/search.ts", status: "completed" },
      });
      await pause();
      emit({ type: "text", startsMessage: true, commentary: true, value: "Checking **tags**." });
      await pause();
      emit({ type: "status", value: "running" });
      await pause();
      emit({
        type: "tool",
        value: { id: "b", name: "Read", detail: "src/project.ts", status: "completed" },
      });
      await pause();
      emit({ type: "text", startsMessage: true, value: "Both fields match." });
    } else if ([questionsPrompt, skipQuestions, stopQuestions].some((p) => prompt.endsWith(p))) {
      emit({ type: "text", commentary: true, value: "Checking options." });
      await pause();
      assert.equal(input.provider, "claude");
      assert.equal(input.access, "full-access");
      const questions: AgentQuestion[] = [
        {
          header: "Fields",
          question: "Search which fields?",
          multiSelect: true,
          options: [
            { label: "Names", description: "Match project names" },
            { label: "Tags", description: "Match project tags" },
          ],
        },
        { header: "Query", question: "What is the query?" },
      ];
      // Route the simulated Claude frame through the restricted provider handler.
      const answer = await permission(
        {
          request_id: "fields",
          request: {
            subtype: "can_use_tool",
            tool_name: "AskUserQuestion",
            tool_use_id: "pick-fields",
            input: { questions },
          },
        },
        input,
      );
      if (signal.aborted || prompt.endsWith(skipQuestions)) {
        assert.equal(answer.behavior, "deny");
        if (!signal.aborted) emit({ type: "text", value: "Selection skipped." });
        return;
      }
      assert.deepEqual(answer, {
        behavior: "allow",
        toolUseID: "pick-fields",
        updatedInput: {
          questions,
          answers: { "Search which fields?": "Names, Tags, Notes", "What is the query?": "Orbit" },
        },
      });
      console.log("Simulated Claude updatedInput", JSON.stringify(answer.updatedInput));
      emit({ type: "text", value: "Search options received." });
    } else if ([commentaryOnly, commentaryError, commentaryStop].some((p) => prompt.endsWith(p))) {
      emit({ type: "text", startsMessage: true, commentary: true, value: "Inspecting " });
      emit({ type: "text", commentary: true, value: "the project." });
      await pause();
      if (prompt.endsWith(commentaryError)) throw Error(assertion);
    } else if (prompt.endsWith(consentPrompt) || prompt.endsWith(cancelPrompt)) {
      emit({ type: "text", value: "Waiting for a choice.", startsMessage: true, commentary: true });
      await pause();
      for (const id of ["first", "second"]) {
        const answer = await ask!({ id, name: "Edit", detail: "src/" + id + ".ts" });
        decisions.push(answer.allow);
        if (signal.aborted) return;
      }
      emit({ type: "text", value: "Decisions received." });
    } else if (prompt.endsWith(unfinishedTool)) {
      emit({
        type: "tool",
        value: { id: "run", name: "Command", detail: "bun test", status: "running" },
      });
      emit({ type: "text", value: "No result was reported." });
      await pause();
    } else if (prompt.endsWith(reason)) {
      emit({ type: "status", value: "reasoning" });
      await pause();
      emit({ type: "text", value: explanation });
      await pause();
    } else if (prompt.endsWith(echo)) {
      await pause();
      emit({ type: "text", value: textOnly });
      await pause();
    } else if (prompt.includes("Review the update")) {
      const answer = await ask!({
        id: "question",
        name: "AskUserQuestion",
        detail: "",
        questions: [
          {
            question: "Which fields should match?",
            options: [{ label: "Names and tags" }, { label: "Names only" }],
          },
        ],
      });
      assert.equal(answer.answers?.["Which fields should match?"], "Names and tags");
      const decision = await ask!({
        id: "change",
        name: "Edit",
        detail: "src/search.ts\n\n- const term = query;\n+ const term = query.trim().toLowerCase();",
      });
      assert.equal(decision.allow, true);
      emit({
        type: "tool",
        value: {
          id: "edit",
          name: "Edit",
          status: "completed",
          detail: "src/search.ts",
          changes: [{ path: "src/search.ts", kind: "update" }],
        },
      });
      emit({
        type: "text",
        value:
          "Updated " +
          String.fromCharCode(96) +
          "src/search.ts" +
          String.fromCharCode(96) +
          " to trim the query and match both names and tags.",
      });
      emit({ type: "usage", value: { input: 120, output: 46 } });
    } else if (prompt.endsWith(toolsOnly) || prompt.endsWith(failAfterText)) {
      emit({
        type: "tool",
        value: {
          id: "tests",
          name: "Command",
          detail: "bun test src/search.test.ts",
          status: "completed",
          output: "8 passed, 0 failed",
        },
      });
      if (prompt.endsWith(failAfterText)) {
        emit({ type: "text", value: "The search tests cover" });
        throw Error("Provider connection lost");
      }
    } else if (prompt.endsWith("Check the search tests") || prompt.endsWith("Stop here")) {
      if (prompt.endsWith("Check the search tests")) emit({ type: "status", value: "reasoning" });
      emit({
        type: "tool",
        value: { id: "run", name: "Command", detail: "bun test src/search.test.ts", status: "running" },
      });
      if (prompt.endsWith("Check the search tests")) await pause();
      emit({ type: "text", value: "Checking the search tests." });
      await new Promise<void>((done, fail) => {
        finish = done;
        signal.addEventListener("abort", () => fail(Error("Stopped")), { once: true });
      });
      emit({
        type: "tool",
        value: {
          id: "run",
          name: "Command",
          detail: "bun test src/search.test.ts",
          output: "8 passed, 0 failed",
          status: "completed",
        },
      });
      await pause();
      emit({ type: "text", value: " All eight passed." });
    } else emit({ type: "text", value: "Done with this follow-up." });
    emit({ type: "status", value: "done" });
  },
};
let host = startHost(options);
// New threads keep the editor tabs here, so the chat stays in the side pane.
const seeded = await fetch(host.origin + "/api/preferences", {
  method: "POST",
  headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
  body: JSON.stringify(["device", { reuseTabs: true }]),
});
assert(seeded.ok);
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1550, height: 824 } });
  page.setDefaultTimeout(4500);
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    if (error.message !== "Canceled") errors.push(error.message);
  });
  await page.route("**/api/init", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    await route.fulfill({ response, json: { ...data, providers: { codex: true, claude: true } } });
  });
  await page.route("**/api/models", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/run", async (route) => {
    calls.push(route.request().postDataJSON());
    await route.continue();
  });
  const title = (name: string) => tip(page, name);
  const txt = (name: string) => page.getByText(name, { exact: true });
  const input = page.getByLabel("Message agent");
  const permissions = title("Permissions");
  const attach = title("Attach files, folders or secrets");
  // The page hands a secret to the host once and never saves or sends it anywhere else.
  page.on("request", (request) => {
    const body = request.postData() ?? "";
    if (!request.url().endsWith("/api/saveSecret") && secrets.some((value) => body.includes(value)))
      errors.push("A secret left the page with " + request.url());
  });
  const chat = page.locator(".agent-chat");
  const timer = chat.getByRole("timer");
  const thinking = chat.getByText("Thinking", { exact: true });
  async function checkTranscript() {
    // Include collapsed work contents, which innerText would omit.
    assert.doesNotMatch((await chat.locator(".chat-log").textContent()) ?? "", /\bThought\b|SENTINEL/);
  }
  async function checkStopped() {
    const error = chat.locator(".chat-error").getByText("Stopped", { exact: true });
    await error.waitFor();
    await error.scrollIntoViewIfNeeded();
    const stopped = chat.locator(".chat-agent").filter({ hasText: "Checking the search tests." }).last();
    await tip(stopped, "Interrupted").waitFor();
    await chat.getByText("Stopped by user", { exact: true }).waitFor();
    assert.equal(await stopped.locator(".chat-work,.spin").count(), 0);
    assert.equal(await timer.count(), 0);
  }
  async function withholdSnapshotsAfterDraft(draft: string) {
    const saved = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/persist") &&
        response.request().postDataJSON()[0].threads[0].draft === draft,
    );
    await input.fill(draft);
    await saved;
    await page.route("**/api/persist", (route) => route.fulfill({ json: true }));
  }
  async function restart({ keepWithholdingSnapshots = false } = {}) {
    await page.goto("about:blank");
    if (!keepWithholdingSnapshots) await page.unroute("**/api/persist");
    host.close();
    host = startHost(options);
    const init = page.waitForResponse((response) => response.url().endsWith("/api/init"));
    await page.goto(host.url);
    return (await (await init).json()).state as State;
  }
  async function capture(name: string, keepPointer = false) {
    if (!shots) return;
    if (!keepPointer) await page.mouse.move(1, 1);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(170);
    await page.screenshot({ path: join(shots, name + ".png") });
  }
  await page.goto(host.url);
  await txt("What happens when the query is empty?").waitFor();
  assert.equal(await chat.locator(".chat-work").count(), 0, "Legacy answers have no activity");
  await page.waitForTimeout(450);
  await capture("conversation");
  const bubble = page.locator(".chat-bubble").first();
  assert.deepEqual(
    await bubble.evaluate((node) => {
      const style = getComputedStyle(node);
      return [style.fontSize, style.borderRadius, style.padding, style.backgroundColor, style.maxWidth];
    }),
    ["13px", "14px", "8px 10px", "rgb(43, 45, 48)", "80%"],
  );
  await page.keyboard.press("Control+n");
  await txt("What should we build in orbit?").waitFor();
  await capture("draft");
  await input.fill(firstPrompt);
  await capture("composer");
  const send = title("Send message");
  await page.waitForFunction(
    () =>
      getComputedStyle(document.querySelector(".agent-chat .submit")!).backgroundColor ===
      "rgb(53, 116, 204)",
  );
  assert.equal(await send.evaluate((b) => getComputedStyle(b).backgroundColor), "rgb(53, 116, 204)");
  assert.equal(await input.evaluate((b) => getComputedStyle(b).fontSize), "14px");
  assert.equal(
    await page.locator(".composer").evaluate((b) => getComputedStyle(b).borderColor.includes("0.09")),
    true,
  );
  await send.hover();
  await page.waitForFunction(
    () =>
      getComputedStyle(document.querySelector(".agent-chat .submit")!).backgroundColor ===
      "rgb(47, 102, 180)",
  );
  assert.equal(await send.evaluate((b) => getComputedStyle(b).backgroundColor), "rgb(47, 102, 180)");
  await input.fill("@sea");
  await page.getByRole("option", { name: /src\/search.ts/ }).waitFor();
  await capture("mentions");
  await input.press("Tab");
  await title("Remove attachment · src/search.ts").waitFor();
  // A new thread is listed while it holds text or an attachment.
  const listed = page.locator(".threadbar [data-thread]").filter({ hasText: "New thread" });
  await input.fill("");
  await listed.waitFor();
  await title("Remove attachment · src/search.ts").click();
  await listed.waitFor({ state: "detached" });
  await input.fill("@sea");
  await page.getByRole("option", { name: /src\/search.ts/ }).waitFor();
  await input.press("Tab");
  await listed.waitFor();
  await input.fill("Check @src/search.ts");
  await input.press("Escape");
  await page.waitForTimeout(370);
  await page.reload();
  await title("Remove attachment · src/search.ts").waitFor();
  assert.equal(await draftOf(input), "Check @src/search.ts");
  await title("Remove attachment · src/search.ts").click();
  await attach.click();
  await page
    .getByLabel("Choose files")
    .setInputFiles({ name: "notes.md", mimeType: "text/plain", buffer: Buffer.from("Search tags") });
  await title("Remove attachment · notes.md").waitFor();
  await input.fill("$sea");
  await page.getByRole("option", { name: /\$search/ }).waitFor();
  await input.press("Enter");
  await title("Remove attachment · .agents/skills/search/SKILL.md").waitFor();
  await attach.click();
  await page.getByLabel("Choose files").setInputFiles({
    name: "sample.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    ),
  });
  await title("Remove attachment · sample.png").waitFor();
  await attach.click();
  await capture("attach-menu");
  await chat.getByRole("button", { name: "Attach folder…", exact: true }).click();
  const folder = page.getByRole("textbox", { name: "Attach folder", exact: true });
  await folder.fill(shared + "-missing");
  await folder.press("Enter");
  await chat.getByRole("alert").getByText("Folder not found: ").waitFor();
  await attach.click();
  await chat.getByRole("button", { name: "Attach folder…", exact: true }).click();
  await folder.fill(shared);
  await folder.press("Enter");
  await title("Remove attachment · " + shared).waitFor();
  const secret = page.getByRole("dialog", { name: "Attach secret", exact: true });
  const attachSecret = secret.getByRole("button", { name: "Attach", exact: true });
  await attach.click();
  await chat.getByRole("button", { name: "Attach secret…", exact: true }).click();
  const bounds = (await secret.boundingBox())!;
  const view = page.viewportSize()!;
  assert(Math.abs(bounds.x + bounds.width / 2 - view.width / 2) < 1, "centered across the window");
  assert(Math.abs(bounds.y + bounds.height / 2 - view.height / 2) < 1, "centered down the window");
  const secretField = secret.getByLabel("Name");
  const inputFocused = () => input.evaluate((node) => node === document.activeElement);
  assert(await secretField.evaluate((node) => node === document.activeElement));
  await page.keyboard.press("Escape");
  await secret.waitFor({ state: "detached" });
  assert(await inputFocused(), "Escape returns to the message");
  await attach.click();
  await chat.getByRole("button", { name: "Attach secret…", exact: true }).click();
  await secret.getByLabel("Value").fill(secrets[0]);
  assert(await attachSecret.isDisabled(), "a secret needs a name");
  await secretField.fill("DEPLOY_KEY");
  await capture("attach-secret");
  await attachSecret.click();
  await title("Remove attachment · DEPLOY_KEY").waitFor();
  assert(await inputFocused(), "attaching returns to the message");
  // A pasted API key is offered as a secret first.
  const paste = (text: string) =>
    input.evaluate((node, text) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", text);
      node.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    }, text);
  await input.fill("Use  now");
  await input.press("Home");
  for (let i = 0; i < 4; i++) await input.press("ArrowRight");
  await paste("API_KEY=not-a-known-key");
  assert.equal(await secret.count(), 0);
  assert.equal(await draftOf(input), "Use API_KEY=not-a-known-key now");
  await input.press("Control+z");
  // Not a real key, so it may join the text of a draft that is never sent.
  const harmless = "ghp_" + "zY8xWVut".repeat(4) + "zY8x";
  await paste(harmless);
  await secret.getByRole("button", { name: "Paste as text", exact: true }).click();
  assert.equal(await draftOf(input), "Use " + harmless + " now");
  await input.press("X");
  assert.equal(await draftOf(input), "Use " + harmless + "X now");
  await input.press("Backspace");
  await paste(secrets[1]);
  assert.equal(await secretField.inputValue(), "GITHUB_TOKEN");
  await capture("pasted-secret");
  await attachSecret.click();
  await title("Remove attachment · GITHUB_TOKEN").waitFor();
  await capture("attachments");
  await input.fill("Outline improvements");
  await input.press("Shift+Enter");
  assert((await draftOf(input)).endsWith("\n"));
  await input.press("Enter");
  await txt("Done with this follow-up.").waitFor();
  assert.match(calls[0].prompt, /Check search behavior/);
  assert.equal(calls[0].images?.length, 1);
  assert.match(calls[0].prompt, /^Outline improvements[\s\S]*Search tags/);
  assert(calls[0].prompt.includes("Attached folder: `" + shared + "`"));
  assert.deepEqual(calls[0].folders, [shared]);
  const saved = [...calls[0].prompt.matchAll(/^(\w+) \(saved in `(.+?)`; read it inside commands/gm)];
  assert.deepEqual(
    await Promise.all(saved.map(async ([, name, path]) => [name, await readFile(path, "utf8")])),
    [
      ["DEPLOY_KEY", secrets[0]],
      ["GITHUB_TOKEN", secrets[1]],
    ],
  );
  await chat.locator(".chat-sent-more").click();
  await chat
    .locator(`.chat-sent-file[data-tip=${JSON.stringify(shared)}]`, { hasText: "Folder" })
    .waitFor();
  await chat.locator('.chat-sent-file[data-tip="DEPLOY_KEY"]', { hasText: "Secret" }).waitFor();
  await capture("sent-attachments");
  await input.fill("Check the search tests");
  await input.press("Enter");
  const running = chat.locator(".chat-agent").last();
  await running.getByText("Running bun", { exact: true }).waitFor();
  assert.equal(await thinking.count(), 0, "A running tool suppresses Thinking before any text");
  assert.equal(await running.locator(".chat-work").count(), 0);
  finish();
  await txt("Checking the search tests.").waitFor();
  assert.match(await timer.innerText(), /^Working for /);
  assert.equal(await chat.getByText("Thinking", { exact: true }).count(), 0);
  await input.fill("Summarize the results");
  await input.press("Enter");
  await txt("1 queued").waitFor();
  await input.fill("Keep this draft");
  await capture("queue");
  finish();
  await running.locator('details.chat-step[data-status="completed"]').waitFor({ state: "attached" });
  // The result updates the existing operation above the message.
  await running
    .locator(".chat-step > summary")
    .getByText("bun test src/search.test.ts", { exact: true })
    .waitFor();
  assert.equal(await running.locator(".chat-tool-group").count(), 0);
  await thinking.waitFor();
  finish();
  await page.locator(".answer").filter({ hasText: "All eight passed." }).waitFor();
  await txt("Summarize the results").waitFor();
  await title("Stop agent").waitFor({ state: "detached" });
  assert.equal(calls[2].prompt, "Summarize the results");
  assert.equal(calls[2].sessionId, "test-session");
  assert.deepEqual(calls[2].folders, [shared], "Later turns can still read the folder");
  assert.equal(await draftOf(input), "Keep this draft");
  const command = chat.locator(".chat-agent").filter({ hasText: "All eight passed." });
  await command.locator(".chat-work > summary").click();
  await checkTranscript();
  await command.locator(".chat-step > summary").click();
  await command.getByRole("button", { name: "Show command output" }).click();
  await command.locator("pre").filter({ hasText: "8 passed, 0 failed" }).waitFor();
  await command.locator(".chat-work > summary").click();
  await input.fill("Stop here");
  await input.press("Enter");
  await txt("Checking the search tests.").waitFor();
  await input.fill("Hold until resumed");
  await input.press("Control+Enter");
  await title("Edit follow-up").click();
  await input.fill("Revised after the run");
  await title("Save queued message").click();
  await txt("Revised after the run").waitFor();
  await input.fill("Earlier follow-up");
  await input.press("Control+Enter");
  await title("Move up").click();
  assert.equal(await page.locator(".chat-queue .clip").first().innerText(), "Earlier follow-up");
  await title("Remove follow-up").first().click();
  await running.getByText("Running bun", { exact: true }).waitFor();
  await running.scrollIntoViewIfNeeded();
  await capture("stop-running");
  await title("Stop agent").click();
  await txt("Stopped").waitFor();
  await txt("Resume").waitFor();
  await checkStopped();
  await capture("stopped");
  assert.equal(calls.length, 4);
  await page.waitForTimeout(300);
  await page.reload();
  await txt("Resume").waitFor();
  await checkStopped();
  await capture("stopped-reload");
  assert.equal(await command.locator(".chat-work > summary").count(), 1);
  assert.equal(await command.locator(".chat-step").count(), 1);
  await checkTranscript();
  assert.equal(calls.length, 4);
  await title("Remove follow-up").click();
  await title("Select agent and model").click();
  await title("Claude Code").click();
  await capture("models");
  await txt("Opus 5.5").click();
  // The picker stays open after a pick, as T3 Code's does.
  await page.keyboard.press("Escape");
  // The reloads below restore the last saved snapshot, so the switch has to be in one first.
  const switched = page.waitForResponse((res) => {
    if (!res.url().endsWith("/api/persist")) return false;
    const state: State = res.request().postDataJSON()[0];
    return state.threads.find((t) => t.id === state.current)?.access === "approval-required";
  });
  await permissions.click();
  await page.getByRole("menuitemradio", { name: "Supervised", exact: true }).click();
  await switched;
  await input.fill("Review the update");
  await send.click();
  const questions = chat.getByRole("group", { name: "Agent questions", exact: true });
  const buttons = questions.locator(".chat-approval-actions button");
  const submitAnswers = buttons.first();
  async function checkQuestions() {
    await questions.waitFor();
    assert.equal(await questions.evaluate((el) => el.contains(document.activeElement)), false);
    assert.equal(await input.isVisible(), false);
    assert.equal(await chat.locator(".chat-context").isVisible(), false);
    assert.equal(await title("Stop agent").isVisible(), true);
    assert.equal(await timer.count(), 0);
    assert.equal(await thinking.count(), 0);
    assert.equal(await submitAnswers.isDisabled(), true);
  }
  await checkQuestions();
  const questionCard = (await questions.boundingBox())!;
  console.log("Question geometry", JSON.stringify(questionCard));
  assert.deepEqual(
    [questionCard.x, questionCard.y, questionCard.width, questionCard.height].map(Math.round),
    [1001, 543, 484, 233],
  );
  await capture("question");
  const skip = questions.getByRole("button", { name: "Skip" });
  async function questionAction(name: string) {
    await capture(name, true);
    const state = await buttons.evaluateAll((buttons) =>
      buttons.map((el) => {
        const style = getComputedStyle(el);
        return {
          text: el.textContent,
          hover: el.matches(":hover"),
          focus: el.matches(":focus-visible"),
          opacity: style.opacity,
          bg: style.backgroundColor,
          outline: style.outline,
          offset: style.outlineOffset,
        };
      }),
    );
    console.log("ACTION", name, JSON.stringify(state));
    assert.equal(state.at(-1)!.opacity, "1");
    assert(await title("Stop agent").isVisible());
    return state[0];
  }
  await questions.getByText("Which fields should match?", { exact: true }).hover();
  await questionAction("question-hover");
  await page.reload();
  await checkQuestions();
  const choice = questions.getByRole("radio", { name: "Names and tags" });
  const custom = questions.getByRole("textbox", { name: "Which fields should match?" });
  // Tab out of the group and back in without selecting an answer.
  await choice.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  assert(await choice.evaluate((el) => el.matches(":focus-visible")));
  await page.keyboard.press("Space");
  assert(await choice.isChecked());
  await capture("question-radio-focus");
  await custom.fill("Other");
  assert.equal(await choice.isChecked(), false);
  await choice.press("Space");
  assert.equal(await custom.inputValue(), "");
  await capture("question-reload");
  await questions.getByRole("radio", { name: "Names only" }).click();
  await choice.click();
  await capture("question-pointer");
  await submitAnswers.hover();
  assert((await questionAction("question-action-hover")).hover);
  await page.mouse.move(1, 1);
  // Past the other option and the answer box.
  for (let i = 0; i < 3; i++) await page.keyboard.press("Tab");
  const focused = await questionAction("question-action-focus");
  assert(focused.focus);
  assert.equal(focused.offset, "2px");
  await page.keyboard.press("Enter");
  const approval = chat.getByRole("group", { name: "Approval required", exact: true });
  const approve = approval.getByRole("button", { name: "Approve", exact: true });
  const decline = approval.getByRole("button", { name: "Decline", exact: true });
  async function checkApproval(detail: string) {
    await approval.getByRole("status").getByText("Approval required", { exact: true }).waitFor();
    assert.deepEqual(await approval.locator("button").allTextContents(), [
      ...["Approve", "Decline", "Cancel"],
    ]);
    assert.equal(await approval.locator("pre").textContent(), detail);
    assert.equal(await input.isVisible(), false);
    assert.equal(await permissions.isVisible(), false);
    assert.equal(await title("Stop agent").isVisible(), true);
    assert.equal(await timer.count(), 0);
    assert.equal(await thinking.count(), 0);
  }
  const editDetail =
    "Edit\nsrc/search.ts\n\n- const term = query;\n+ const term = query.trim().toLowerCase();";
  await checkApproval(editDetail);
  await page.reload();
  await checkApproval(editDetail);
  assert.equal(await chat.getByText("Thinking", { exact: true }).count(), 0);
  assert.equal(calls.length, 5, "Reload must not run a second provider");
  await capture("approval");
  await approve.click();
  await txt("1 file changed").waitFor();
  await input.waitFor();
  await title("Stop agent").waitFor({ state: "detached" });
  await capture("changes");
  assert.equal(calls[4].access, "approval-required");
  assert.equal(calls[4].sessionId, undefined);
  assert.equal(calls[4].provider, "claude");
  const rewindActions = chat.locator(".chat-user").getByLabel(/^(Edit from Here|Rewind Conversation)$/);
  assert.equal(await rewindActions.count(), 2 * (await chat.locator(".chat-user").count()));
  await title("Fork from here").first().click();
  await txt("Go to parent thread").waitFor();
  assert.equal(await chat.locator(".chat-user").count(), 1);
  // Only the journal of the parent can rewind the message this fork inherited.
  assert.equal(await chat.locator(".chat-user").getByLabel("Use in draft").count(), 1);
  assert.equal(await rewindActions.count(), 0);
  await page.keyboard.press("Control+n");
  function savedReply(state: State, text: string): Message | undefined {
    return state.threads.find((t) => t.id === state.current)?.messages.find((m) => m.text === text);
  }
  function waitForSnapshot(text: string) {
    return page
      .waitForResponse(
        (res) =>
          res.url().endsWith("/api/persist") &&
          !!savedReply(res.request().postDataJSON()[0], text)?.finishedAt,
      )
      .then((res) => savedReply(res.request().postDataJSON()[0], text)!);
  }

  await input.fill(reason);
  await input.press("Enter");
  await thinking.waitFor();
  await timer.filter({ hasText: /^Working for [1-9]\d*s$/ }).waitFor();
  await chat.locator(".chat-step").getByText("Preparing workspace").waitFor();
  assert.equal(await chat.locator(".chat-agent details, .chat-agent .lucide-chevron-right").count(), 0);
  await checkTranscript();
  await capture("live-thinking");
  const activeCalls = calls.length;
  await page.reload();
  await thinking.waitFor();
  assert.match(await timer.innerText(), /^Working for [1-9]\d*s$/, "Reload keeps the original start");
  assert.equal(calls.length, activeCalls);
  // Withhold all further snapshots so a fresh host must rebuild both replies from SQLite events.
  await page.route("**/api/persist", (route) => route.fulfill({ json: true }));
  finish();
  const thought = chat.locator(".chat-agent").filter({ hasText: explanation });
  await thought.locator(".answer").waitFor();
  await thinking.waitFor({ state: "detached" });
  assert.equal(await timer.count(), 1);
  const completed = waitForSnapshot(explanation);
  finish();
  const summary = thought.locator(".chat-work > summary");
  await summary.waitFor();
  const recorded = await completed;
  assert.deepEqual(recorded.providerStatuses, ["reasoning"]);
  assert.deepEqual(
    recorded.steps?.map((step) => [step.name, step.status]),
    [["Preparing workspace", "completed"]],
  );
  assert(recorded.createdAt && recorded.finishedAt);
  assert.equal(await summary.innerText(), "Worked for " + workDuration(recorded));
  assert.equal(await timer.count(), 0);
  await summary.click();
  await checkTranscript();
  const preparation = thought.locator(".chat-step");
  await preparation.getByText("Preparing workspace").waitFor();
  assert.equal(await preparation.locator("summary, .lucide-chevron-right").count(), 0);
  const box = (await preparation.boundingBox())!;
  const header = (await summary.boundingBox())!;
  assert.equal(box.x, header.x);
  assert.equal(box.y, header.y + header.height);
  assert.equal(box.height, 26);
  assert.equal((await preparation.locator("svg").boundingBox())!.x, header.x + 4);
  const meta = thought.locator(".chat-meta");
  await page.mouse.move(1, 1);
  assert.equal(await meta.evaluate((el) => getComputedStyle(el).opacity), "0");
  await page.keyboard.press("Tab");
  assert.equal(await meta.evaluate((el) => getComputedStyle(el).opacity), "1");
  await input.focus();
  await capture("reasoning");
  await summary.click();

  await input.fill(echo);
  await input.press("Enter");
  await thinking.waitFor();
  await timer.filter({ hasText: /^Working for [1-9]\d*s$/ }).waitFor();
  assert.equal(calls.at(-1)?.provider, "claude");
  assert.equal(await running.locator("details, .lucide-chevron-right").count(), 0);
  await capture("waiting");
  finish();
  const reply = chat.locator(".chat-agent").filter({ hasText: textOnly });
  await reply.waitFor();
  await timer.filter({ hasText: /^Working for [1-9]\d*s$/ }).waitFor();
  assert.equal(await reply.locator(".chat-work,.chat-status").count(), 0);
  await capture("live-text");
  const persisted = waitForSnapshot(textOnly);
  finish();
  const echoMessage = await persisted;
  assert(echoMessage.createdAt && echoMessage.finishedAt);
  assert.deepEqual(echoMessage.providerStatuses, ["running", "done"]);
  assert(!echoMessage.steps?.length);
  await reply.locator(".chat-meta").waitFor();
  assert.equal(await reply.locator(".chat-work,.chat-status").count(), 0);
  assert.equal(await timer.count(), 0);
  await capture("text-only");

  const state = await restart();
  const recovered = savedReply(state, explanation)!;
  assert.equal(recorded.createdAt, recovered.createdAt);
  assert.equal(recorded.finishedAt, recovered.finishedAt);
  assert.equal(echoMessage.finishedAt, savedReply(state, textOnly)?.finishedAt);
  assert.deepEqual(recovered.providerStatuses, recorded.providerStatuses);
  assert.deepEqual(savedReply(state, textOnly)?.providerStatuses, echoMessage.providerStatuses);
  await reply.locator(".chat-meta").waitFor();
  assert.equal(calls.length, activeCalls + 1);
  assert.equal(await chat.locator(".chat-work").count(), 1);
  assert.equal(await reply.locator(".chat-work,.chat-status").count(), 0);
  assert.equal(await summary.innerText(), "Worked for " + workDuration(recovered));
  await summary.click();
  await checkTranscript();
  assert.equal(await chat.locator(".chat-step").count(), 1);
  await chat.locator(".chat-step").getByText("Preparing workspace").waitFor();
  assert.doesNotMatch(await chat.innerText(), /Provider started|Provider finished/);
  await capture("recovered");
  await page.reload();
  await reply.locator(".chat-meta").waitFor();
  assert.equal(await chat.locator(".chat-work").count(), 1);
  assert.equal(await summary.innerText(), "Worked for " + workDuration(recovered));
  await input.fill(noActivity);
  await input.press("Enter");
  const plain = chat.locator(".chat-agent").filter({ hasText: "Two fields." });
  await plain.locator(".chat-meta").waitFor();
  assert.equal(await plain.locator(".chat-work").count(), 0, "Timestamps alone are not activity");
  console.log(
    "Reasoning duration, snapshot / journal:",
    workDuration(recorded),
    workDuration(recovered),
  );
  // Exercise the real Codex parser with local JSONL, including a completed-only reasoning item.
  await page.keyboard.press("Control+n");
  await title("Select agent and model").click();
  await title("Codex").click();
  await txt("GPT-6.3 Astra").click();
  await page.keyboard.press("Escape");
  await withholdSnapshotsAfterDraft(codexPrompt);
  await input.press("Enter");
  const parsed = chat.locator(".chat-agent").filter({ hasText: "prompt=" + codexPrompt });
  const followUp = chat.locator(".chat-agent").filter({ hasText: "prompt=" + codexFollowUp });
  await parsed.locator(".chat-meta").waitFor();
  function assistantReplies(state: State) {
    return state.threads
      .find((t) => t.id === state.current)!
      .messages.filter((m) => m.role === "assistant");
  }
  const completion = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/persist") &&
      !!assistantReplies(response.request().postDataJSON()[0])[1]?.finishedAt,
  );
  await input.fill(codexFollowUp);
  await input.press("Enter");
  const snapshot = assistantReplies((await completion).request().postDataJSON()[0]);
  assert.deepEqual(snapshot[0].providerStatuses, ["reasoning", "reasoning"]);
  assert.deepEqual(snapshot[1].providerStatuses, ["running", "reasoning", "reasoning", "done"]);
  assert(!snapshot[1].steps?.length);
  async function checkMarkers() {
    await followUp.locator(".chat-meta").waitFor();
    assert.equal(await followUp.locator(".chat-work,.chat-work-list,.chat-status").count(), 0);
    assert.equal(await chat.locator(".chat-work").count(), 1);
    await parsed.locator(".chat-work > summary").click();
    assert.deepEqual(await parsed.locator(".chat-step").allInnerTexts(), ["Preparing workspace"]);
    await checkTranscript();
  }
  await checkMarkers();
  await capture("markers");
  assert.equal(calls.at(-1)?.provider, "codex");
  const codexCalls = calls.length;
  const replay = await restart();
  assert.equal(replay.threads.find((t) => t.id === replay.current)?.title, codexPrompt);
  const recoveredMarkers = assistantReplies(replay);
  assert.equal(recoveredMarkers.length, 2);
  assert(!recoveredMarkers[1].steps?.length);
  for (const [i, message] of recoveredMarkers.entries()) {
    assert.deepEqual(message.providerStatuses, snapshot[i].providerStatuses);
    assert.equal(message.createdAt, snapshot[i].createdAt);
    assert.equal(message.finishedAt, snapshot[i].finishedAt);
  }
  const db = new Database(project.database, { readonly: true });
  try {
    assert.equal(db.query("SELECT 1 FROM turnEvents WHERE payload LIKE '%SENTINEL%'").get(), null);
  } finally {
    db.close();
  }
  await checkMarkers();
  assert.equal(calls.length, codexCalls);
  await capture("replayed-count");

  // The host checks a new workspace on the first send. Neither provider invocation emits any events.
  await page.keyboard.press("Control+n");
  await withholdSnapshotsAfterDraft(emptyPrompt);
  const empty = chat.locator(".answer").getByText("(empty response)", { exact: true });
  for (const index of [0, 1]) {
    const saved = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/persist") &&
        response.request().postDataJSON()[0].threads[0].messages[index * 2 + 1]?.text ===
          "(empty response)",
    );
    if (index) await input.fill(emptyPrompt);
    await input.press("Enter");
    await empty.nth(index).waitFor();
    const message = (await saved).request().postDataJSON()[0].threads[0].messages[
      index * 2 + 1
    ] as Message;
    assert.equal(message.steps?.length ?? 0, index === 0 ? 1 : 0);
    assert.equal(message.providerStatuses, undefined);
  }
  const emptyReplay = await restart();
  assert.equal(emptyReplay.threads.find((t) => t.id === emptyReplay.current)?.title, emptyPrompt);
  const replies = emptyReplay.threads
    .find((t) => t.id === emptyReplay.current)
    ?.messages.filter((m) => m.role === "assistant");
  assert.deepEqual(
    replies?.map((m) => m.text),
    ["(empty response)", "(empty response)"],
  );
  assert.equal(replies?.[0]?.steps?.[0]?.output, "Workspace preparation completed.");
  await empty.nth(1).waitFor();
  assert.equal(await chat.locator(".chat-work").count(), 1);
  assert.equal(calls.length, codexCalls + 2);
  await capture("empty");

  // Force journal recovery of a tool-only turn, a failed partial answer and a stopped command.
  await page.keyboard.press("Control+n");
  await withholdSnapshotsAfterDraft(toolsOnly);
  const toolReply = chat.locator(".chat-agent").first();
  const partial = chat.locator(".chat-agent").filter({ hasText: "The search tests cover" });
  const stopped = chat.locator(".chat-agent").filter({ hasText: "Checking the search tests." });
  async function checkToolsOnly() {
    await toolReply.locator(".chat-step > summary").waitFor();
    assert.equal(await toolReply.locator(".answer,.chat-work").count(), 0);
  }
  async function checkOlderReply(row: typeof partial) {
    const summary = row.locator(".chat-work > summary");
    await summary.waitFor();
    assert.match(await summary.innerText(), /^Worked for /);
    assert.equal(await row.locator(".chat-work[open]").count(), 0);
    assert.equal(await row.locator(".chat-step > summary").isVisible(), false);
    await row.locator(".answer").waitFor();
  }
  async function checkOlderFailure() {
    await checkToolsOnly();
    await checkOlderReply(partial);
    await partial
      .locator(".chat-work + .chat-error.failed")
      .getByText("Provider connection lost")
      .waitFor();
    await partial.locator(".chat-error + .answer").waitFor();
  }
  async function checkOlderStop() {
    await checkOlderReply(stopped);
    assert.equal(await chat.locator(".chat-stopped").count(), 1);
    const notice = stopped.locator(".chat-work .chat-stopped");
    assert.equal(await notice.count(), 1);
    assert.equal(await notice.isVisible(), false);
  }
  await input.press("Enter");
  await toolReply.locator(".chat-meta").waitFor();
  await toolReply.locator(".chat-step > summary").click();
  await toolReply.getByRole("button", { name: "Show command output" }).click();
  await toolReply.getByText(/8 passed, 0 failed/).waitFor();
  await toolReply.locator(".chat-step > summary").click();
  await input.fill(failAfterText);
  await input.press("Enter");
  await checkToolsOnly();
  await chat.locator(".chat-error").getByText("Provider connection lost").waitFor();
  await partial.locator(".chat-step > summary").waitFor();
  assert.equal(await partial.locator(".chat-work").count(), 0);
  await capture("unfolded");
  await input.fill("Stop here");
  assert.equal(await partial.locator(".chat-work").count(), 0, "A draft is not a new turn");
  await input.press("Enter");
  await running.getByText("Running bun", { exact: true }).waitFor();
  await running.locator(".answer").waitFor();
  await checkOlderFailure();
  await title("Stop agent").click();
  await checkStopped();
  const beforeRestart = calls.length;
  await restart({ keepWithholdingSnapshots: true });
  await checkOlderFailure();
  await checkStopped();
  assert.equal(await chat.locator(".chat-work").count(), 1);
  assert.equal(calls.length, beforeRestart);
  await page.setViewportSize({ width: 1550, height: 940 });
  await capture("unfolded-replay");

  await input.fill(echo);
  await checkStopped();
  await input.press("Enter");
  await thinking.waitFor();
  await checkOlderStop();
  await timer.filter({ hasText: /^Working for [1-9]\d*s$/ }).waitFor();
  await capture("next-turn");
  finish();
  await reply.locator(".answer").waitFor();
  finish();
  await reply.locator(".chat-meta").waitFor();
  await checkOlderStop();
  await restart();
  await reply.locator(".chat-meta").waitFor();
  await checkOlderFailure();
  await checkOlderStop();
  assert.equal(await chat.locator(".chat-work").count(), 2);
  assert.equal(calls.length, beforeRestart + 1);
  await page.setViewportSize({ width: 1550, height: 1080 });
  await capture("older-interruptions");
  await stopped.locator(".chat-work > summary").click();
  await tip(stopped, "Interrupted").waitFor();
  await stopped.getByText("Stopped by user").waitFor();

  // Match the W Code interrupted-command capture with the same Orbit transcript.
  await page.setViewportSize({ width: 1550, height: 824 });
  await page.keyboard.press("Control+n");
  await withholdSnapshotsAfterDraft(firstPrompt);
  await input.press("Enter");
  await chat.locator(".chat-agent .chat-meta").waitFor();
  await input.fill(stopCommand);
  await input.press("Enter");
  const commandRows = chat.locator(
    ".chat-work-list > .chat-step > summary, .chat-tool-group > summary, .chat-error",
  );
  const labels = () =>
    commandRows.evaluateAll((rows) =>
      rows.map((row) => Array.from(row.querySelectorAll("span"), (span) => span.textContent)),
    );
  const stopRows = [["bun test"], ["Stopped", "Stopped by user"]];
  async function checkCommandRows() {
    await chat.locator(".chat-error").getByText(assertion, { exact: true }).waitFor();
    assert.deepEqual(await labels(), [...stopRows, ["Exit 1", "bun test"], ["Failed", assertion]]);
    // W Code keeps the stop in the activity list, with an 8px gap before a provider error.
    const [command, stop, exit, failure] = await commandRows.evaluateAll((rows) =>
      rows.map((row) => row.getBoundingClientRect().top),
    );
    assert.equal(stop - command, 26);
    assert.equal(failure - exit, 34);
    assert.equal(await chat.locator(".chat-work").count(), 1);
    assert.equal(await timer.count(), 0);
    await checkTranscript();
  }
  await chat.getByText("Running bun", { exact: true }).waitFor();
  assert.deepEqual(await labels(), [["Running bun"]]);
  assert.equal(await thinking.count(), 0);
  await capture("command-running");
  await title("Stop agent").click();
  await chat.getByText("Stopped by user", { exact: true }).waitFor();
  assert.deepEqual(await labels(), stopRows);
  await capture("command-stopped");
  await input.fill(failCommand);
  await input.press("Enter");
  await checkCommandRows();
  await capture("command-failed");
  const commandCalls = calls.length;
  const commandReplay = await restart();
  await checkCommandRows();
  assert.equal(calls.length, commandCalls);
  const commandReplies = assistantReplies(commandReplay);
  assert.equal(commandReplies[1].steps?.[0].status, "interrupted");
  assert.equal(commandReplies[1].steps?.[0].exitCode, undefined);
  assert.equal(commandReplies[2].steps?.[0].exitCode, 1);
  await capture("command-replay");
  const failedReply = chat.locator(".chat-agent").last();
  const metaOpacity = () =>
    failedReply.locator(".chat-meta").evaluate((node) => getComputedStyle(node).opacity);
  assert.equal(await metaOpacity(), "0");
  await failedReply.hover();
  assert.equal(await metaOpacity(), "1");
  await failedReply.getByLabel("Fork from here").click({ trial: true });
  await failedReply.getByLabel("Review turn").click({ trial: true });
  await commandRows.nth(2).click();
  await failedReply.getByRole("button", { name: "Show command output" }).click();
  await chat.locator(".chat-step pre").filter({ hasText: assertion }).waitFor();
  await commandRows.nth(2).click();
  await commandRows.last().hover();
  await commandRows.last().getByLabel("Restore prompt").click();
  assert.equal(await draftOf(input), failCommand);
  await page.setViewportSize({ width: 540, height: 650 });
  assert(await chat.evaluate((n) => n.scrollWidth === n.clientWidth));
  await page.keyboard.press("Control+n");
  await withholdSnapshotsAfterDraft(stopLikeError);
  await input.press("Enter");
  const providerFailure = chat.locator(".chat-error.failed");
  await providerFailure.getByText("Stopped", { exact: true }).waitFor();
  await providerFailure.getByText("Failed", { exact: true }).waitFor();
  await restart();
  await providerFailure.getByText("Stopped", { exact: true }).waitFor();
  assert.equal(await chat.locator(".chat-stopped").count(), 0);

  // A successful final answer can arrive without a matching tool completion.
  await page.setViewportSize({ width: 1550, height: 824 });
  await withholdSnapshotsAfterDraft(unfinishedTool);
  await input.press("Enter");
  const unfinished = chat.locator(".chat-agent").filter({ hasText: "No result was reported." });
  await unfinished.getByText("Running bun").waitFor();
  await unfinished.getByRole("timer").waitFor();
  assert.equal(await unfinished.locator(".chat-work").count(), 0);
  await capture("unfinished-live");
  finish();
  async function checkFinalAnswer() {
    await checkOlderReply(unfinished);
    await chat.locator(".chat-error.failed + .answer").getByText("Checking the provider.").waitFor();
    await providerFailure.getByText("Stopped", { exact: true }).waitFor();
    assert.equal(await chat.locator(".chat-stopped").count(), 0);
    assert.equal(await timer.count(), 0);
  }
  await checkFinalAnswer();
  const finalReplay = await restart();
  await checkFinalAnswer();
  assert.equal(assistantReplies(finalReplay).at(-1)?.steps?.[0].status, "interrupted");
  await capture("unfinished-final");

  // Repeat the W Code command transcript with partial answers before stop and failure.
  commandScenario = "partial";
  await page.keyboard.press("Control+n");
  await withholdSnapshotsAfterDraft(firstPrompt);
  await input.press("Enter");
  await chat.locator(".chat-agent .chat-meta").waitFor();
  await input.fill(stopCommand);
  await input.press("Enter");
  await stopped.getByText("Running bun").waitFor();
  assert.equal(await stopped.locator(".chat-work").count(), 0);
  await title("Stop agent").click();
  await checkStopped();
  await chat.locator(".chat-agent:has(.answer) + .chat-stopped").waitFor();
  await capture("partial-stopped");
  await input.fill(failCommand);
  await input.press("Enter");
  await chat.locator(".chat-agent:has(.answer) + .chat-error.failed").getByText(assertion).waitFor();
  await checkOlderStop();
  await partial.getByText("Exit 1").waitFor();
  assert.equal(await partial.locator(".chat-work").count(), 0);
  assert(
    await chat
      .locator(".chat-log")
      .evaluate((log) => log.scrollHeight - log.clientHeight - log.scrollTop <= 1),
  );
  await capture("partial-failed");
  await page.setViewportSize({ width: 1550, height: 1080 });
  await input.fill(queryPrompt);
  await input.press("Enter");
  async function checkPartialHistory() {
    await chat.getByText(/An empty query returns/).waitFor();
    await checkOlderStop();
    await checkOlderReply(partial);
    await partial.locator(".chat-work + .chat-error.failed").getByText(assertion).waitFor();
    await partial.locator(".chat-error + .answer").waitFor();
    assert.equal(await chat.locator(".chat-error").count(), 2);
  }
  const historyLog = chat.locator(".chat-log");
  const historyPosition = () =>
    historyLog.evaluate((log) => ({
      top: log.scrollTop,
      overflow: log.scrollHeight - log.clientHeight,
    }));
  async function expandHistory(shot: string) {
    // Both summaries are on screen. Playwright's click retry can scroll a moving
    // target into view while W Code lazily populates the first work group.
    const before = await historyPosition();
    assert(before.overflow > 0 && before.top === before.overflow, "History follows the final answer");
    const positions = [before];
    for (const row of [stopped, partial]) {
      await row.locator(".chat-work > summary").click({ scroll: "none" });
      await row.locator(".chat-work[open] .chat-step > summary").waitFor();
      const after = await historyPosition();
      assert.equal(after.top, before.top, "Expanding work preserves the transcript position");
      assert(after.overflow > positions.at(-1)!.overflow);
      positions.push(after);
    }
    await stopped.locator(".chat-work .chat-stopped").getByText("Stopped by user").waitFor();
    await partial.locator(".chat-work").getByText("Exit 1").waitFor();
    await title("Scroll to bottom").waitFor();
    await capture(shot);
    assert.equal((await historyPosition()).top, before.top);
    console.log(shot, JSON.stringify(positions));
    return positions;
  }
  await checkPartialHistory();
  await capture("partial-older");
  const partialCalls = calls.length;
  const originalPositions = await expandHistory("partial-expanded");
  await restart();
  await checkPartialHistory();
  assert.equal(calls.length, partialCalls);
  await capture("partial-replay");
  assert.deepEqual(await expandHistory("partial-expanded-replay"), originalPositions);
  // Also compare the expanded layout with W Code at the top of the transcript.
  await historyLog.hover();
  await page.mouse.wheel(0, -500);
  await page.waitForFunction(() => document.querySelector(".chat-log")?.scrollTop === 0);
  await capture("partial-expanded-top");
  // A reader partway through history should keep their place on collapse and reopen.
  await historyLog.hover();
  await page.mouse.wheel(0, Math.floor(originalPositions[1].overflow / 2));
  await page.waitForFunction(() => document.querySelector(".chat-log")!.scrollTop > 0);
  const scrolled = await historyPosition();
  assert(scrolled.top < originalPositions[1].overflow);
  const failureSummary = partial.locator(".chat-work > summary");
  await failureSummary.click({ scroll: "none" });
  assert.equal((await historyPosition()).top, scrolled.top);
  await failureSummary.click({ scroll: "none" });
  assert.deepEqual(await historyPosition(), scrolled);
  await title("Scroll to bottom").click();
  await title("Scroll to bottom").waitFor({ state: "hidden" });
  await stopped.getByLabel("Restore prompt").click();
  assert.equal(await draftOf(input), stopCommand);
  await input.fill("");
  await partial.getByLabel("Restore prompt").click();
  assert.equal(await draftOf(input), failCommand);

  // Match W Code's two-second command, five-second result wait and failed read.
  commandScenario = "completion";
  await page.setViewportSize({ width: 1550, height: 824 });
  await page.keyboard.press("Control+n");
  await withholdSnapshotsAfterDraft(firstPrompt);
  await input.press("Enter");
  await chat.locator(".chat-agent .chat-meta").waitFor();
  await input.fill(stopCommand);
  await input.press("Enter");
  const liveCommand = running.getByText("Running bun", { exact: true });
  await liveCommand.waitFor();
  await running.locator('details.chat-step[data-status="completed"]').waitFor({ state: "attached" });
  await liveCommand.waitFor();
  assert.equal(await thinking.count(), 0);
  await timer.filter({ hasText: /^Working for 4s$/ }).waitFor();
  assert(await liveCommand.isVisible());
  assert.equal(await thinking.count(), 0);
  assert.equal(await running.locator(".answer").count(), 0);
  await capture("tool-completed");
  await running.getByText("All checks passed.").waitFor({ timeout: 8000 });
  await running.locator(".chat-step > summary").getByText("bun test", { exact: true }).waitFor();
  assert.equal(await liveCommand.count(), 0);
  assert.equal(await thinking.count(), 0);
  finish();
  await checkOlderReply(running);
  const successful = chat.locator(".chat-agent").filter({ hasText: "All checks passed." });
  async function checkSuccessfulCommand(replayed = false) {
    const work = successful.locator(".chat-work > summary");
    await work.click();
    const step = successful.locator('details.chat-step[data-status="completed"]');
    await checkCommandOutput(step, "success", "Fixture complete", replayed);
    await step.locator("summary").click();
    await work.click();
  }
  await checkSuccessfulCommand();
  // Compare identical transcripts. A later failed read changes the scroll position.
  const successfulCalls = calls.length;
  const completedReplay = assistantReplies(await restart({ keepWithholdingSnapshots: true }));
  assert.equal(completedReplay[1].steps?.[0].output, "Fixture complete");
  await checkSuccessfulCommand(true);
  assert.equal(calls.length, successfulCalls);
  await input.fill(failCommand);
  await input.press("Enter");
  const failedRead = running.locator(".chat-step > summary.failed");
  async function checkReadFailure() {
    await chat.locator(".chat-error.failed").getByText(assertion, { exact: true }).waitFor();
    assert.deepEqual(await failedRead.locator("span").allTextContents(), ["Failed", "Read notes.md"]);
    assert.equal(await failedRead.locator("svg.chat-work-icon:first-child").count(), 1);
    assert.equal(await running.locator(".chat-work").count(), 0);
    assert.equal(await chat.locator(".chat-work").count(), 2);
    assert.equal(await timer.count(), 0);
    assert.equal(await thinking.count(), 0);
    await checkTranscript();
  }
  await checkReadFailure();
  await capture("tool-failed");
  const toolCalls = calls.length;
  const toolReplay = assistantReplies(await restart());
  await checkReadFailure();
  assert.equal(calls.length, toolCalls);
  assert.equal(toolReplay[1].steps?.[0].status, "completed");
  assert.equal(toolReplay[1].steps?.[0].exitCode, 0);
  assert.equal(toolReplay[1].steps?.[0].output, "Fixture complete");
  assert.equal(toolReplay[2].steps?.[0].status, "failed");
  assert.equal(toolReplay[2].steps?.[0].exitCode, undefined);
  await failedRead.click();
  await running.locator(".chat-step pre").filter({ hasText: assertion }).waitFor();

  // Match the W Code fixture's four tool starts, then complete them out of order.
  await page.setViewportSize({ width: 1550, height: 1080 });
  await page.keyboard.press("Control+n");
  await withholdSnapshotsAfterDraft(firstPrompt);
  await input.press("Enter");
  await chat.locator(".chat-agent .chat-meta").waitFor();
  await input.fill(parallelTools);
  await input.press("Enter");
  const operations = running.locator(".chat-step > summary, .chat-step.chat-activity");
  const group = running.locator(".chat-tool-group");
  const heading = group.locator(":scope > summary");
  const statuses = () =>
    group
      .locator(".chat-step")
      .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-status")));
  async function checkLiveGroup(labels: string[], states: string[]) {
    await heading.getByText(labels.at(-1)!, { exact: true }).waitFor();
    assert.deepEqual(await heading.locator("span").allTextContents(), labels);
    assert.deepEqual(await statuses(), states);
    assert.equal(await thinking.count(), 0);
    assert.equal(await timer.count(), 1);
  }
  const allDone = Array(4).fill("completed");
  const projectLabel = ["Using", "Read src/project.ts"];
  await checkLiveGroup(projectLabel, Array(4).fill("running"));
  assert.equal(await operations.first().isVisible(), false);
  await capture("running");
  await heading.click();
  await operations.last().waitFor();
  async function checkDetails() {
    assert.deepEqual(
      await operations.evaluateAll((rows) =>
        rows.map((row) => Array.from(row.querySelectorAll("span"), (span) => span.textContent)),
      ),
      [["bun test"], ["git status"], ["Used", "Read src/search.ts"], ["Used", "Read src/project.ts"]],
    );
    const box = (await heading.boundingBox())!;
    const first = (await operations.first().boundingBox())!;
    assert.equal(first.x - box.x, 23);
    assert.equal(first.y - box.y, 30);
    assert.equal(first.height, 26);
  }
  await checkDetails();
  await capture("expanded");
  finish();
  await checkLiveGroup(
    ["Using", "Read src/search.ts"],
    ["completed", "running", "running", "completed"],
  );
  await checkDetails();
  await capture("first-pair");
  finish();
  await checkLiveGroup(["Running git"], ["completed", "running", "completed", "completed"]);
  await capture("second-read");
  finish();
  await checkLiveGroup(projectLabel, allDone);
  await capture("last");
  finish();
  async function checkFinishedTools(replayed = false) {
    await running.getByText("Both checks and both reads finished.").waitFor();
    await running.locator(".chat-meta").waitFor();
    if (!replayed) await capture("answer");
    await running.locator(".chat-work > summary").click();
    await heading.getByText("Ran 2 commands and used 2 tools", { exact: true }).waitFor();
    assert.equal(await operations.first().isVisible(), !replayed);
    if (replayed) await heading.click();
    await checkDetails();
    assert.deepEqual(await statuses(), allDone);
    assert.equal(await operations.locator(".spin").count(), 0);
    assert.equal(await operations.getByText(/^Running |^Using$/).count(), 0);
    assert.equal(await timer.count(), 0);
    assert.equal(await thinking.count(), 0);
  }
  await checkFinishedTools();
  await capture("finished");
  await operations.first().click();
  const commandDetails = group.locator("pre").filter({ hasText: "bun test" });
  await commandDetails.waitFor();
  assert.equal((await commandDetails.boundingBox())!.height, 41.125);
  await capture("output");
  await heading.click();
  assert.equal(await operations.first().isVisible(), false);
  await capture("closed");
  const parallelCalls = calls.length;
  const parallelReplay = assistantReplies(await restart());
  await checkFinishedTools(true);
  assert.equal(calls.length, parallelCalls);
  assert.deepEqual(
    parallelReplay[1].steps?.map((s) => [s.id, s.status]),
    ["test", "status", "search", "project"].map((id) => [id, "completed"]),
  );
  await capture("parallel-replay");

  await page.setViewportSize({ width: 1550, height: 1440 });
  await page.keyboard.press("Control+n");
  await withholdSnapshotsAfterDraft(firstPrompt);
  await input.press("Enter");
  await chat.locator(".chat-agent .chat-meta").waitFor();
  const fold = running.locator(".chat-work > summary");
  const singleShot = (name: string) => capture("single-" + name);
  const wrench = "M14 6a5 5 0 0 0-5 7l-6 6 2 2 6-6a5 5 0 0 0 7-5l-3 3-4-4z";
  const pencil = "m15 5 4 4M4 20l5-1L21 7l-4-4L5 15z";
  for (const edit of [false, true]) {
    const name = edit ? "edit" : "read";
    await input.fill(edit ? editPath : inspectPath);
    await input.press("Enter");
    const live = edit ? ["Editing", "src/search.ts"] : ["Using", "Read src/search.ts"];
    const settled = edit ? ["Edited", "src/search.ts"] : ["Used", "Read src/search.ts"];
    await checkLiveGroup(live, ["running"]);
    assert.equal(
      await heading.locator("svg:first-child path").getAttribute("d"),
      edit ? pencil : wrench,
    );
    await singleShot(name + "-running");
    await heading.click();
    await operations.waitFor();
    assert.deepEqual(await operations.locator("span").allTextContents(), settled);
    await singleShot(name + "-live-open");
    finish();
    await group.locator('[data-status="completed"]').waitFor();
    await checkLiveGroup(live, ["completed"]);
    await singleShot(name + "-done");
    finish();
    await fold.waitFor();
    await singleShot(name + "-answer");
    await fold.click();
    await operations.waitFor();
    assert.deepEqual(await operations.locator("span").allTextContents(), settled);
    assert.equal(
      await operations.locator("svg:first-child path").getAttribute("d"),
      edit ? pencil : wrench,
    );
    await singleShot(name + "-finished");
    if (edit) {
      assert.equal(await heading.innerText(), "Changed 1 file");
      await heading.click();
      assert.equal(await operations.isVisible(), false);
      await singleShot("edit-closed");
      await heading.click();
      await singleShot("edit-expanded");
      await operations.click();
      assert.equal(await group.locator("pre").innerText(), editDiff);
      await singleShot("edit-detail");
    } else {
      assert.equal(await group.count(), 0);
      assert.equal(await running.locator(".chat-step > summary").count(), 0);
    }
    await fold.click();
  }
  await input.fill(parallelFailure);
  await input.press("Enter");
  await checkApproval("bun test");
  await heading.getByText("Used 1 tool and ran 1 command", { exact: true }).waitFor();
  assert.equal(await thinking.count(), 0);
  assert.deepEqual(await statuses(), ["running", "running"]);
  assert.equal(await timer.count(), 0);
  assert.equal(await chat.locator(".chat-log [role=status]").count(), 0);
  await singleShot("pending");
  await capture("pending");
  const card = (await approval.boundingBox())!;
  const acceptBox = (await approve.boundingBox())!;
  const declineBox = (await decline.boundingBox())!;
  assert.deepEqual(
    [card.x, Math.round(card.y), card.width, Math.round(card.height)],
    [1001, 1254, 484, 138],
  );
  assert.equal(acceptBox.x - card.x, 15);
  assert.equal(declineBox.x - acceptBox.x - acceptBox.width, 8);
  assert.equal(
    await approval.locator("strong").evaluate((el) => getComputedStyle(el).fontWeight),
    "700",
  );
  console.log("Approval geometry", JSON.stringify({ card, acceptBox, declineBox }));
  for (const [button, background] of [
    [approve, "rgb(47, 102, 180)"],
    [decline, "rgb(52, 54, 58)"],
  ] as const) {
    await button.hover();
    await page.waitForFunction(
      ([el, color]) => getComputedStyle(el as Element).backgroundColor === color,
      [await button.elementHandle(), background],
    );
    await capture("hover-" + (await button.innerText()), true);
  }
  await approve.click();
  await heading.getByText("Thinking", { exact: true }).waitFor();
  assert.equal(await thinking.count(), 1);
  await singleShot("failed-wait");
  await heading.click();
  const failedOperation = operations.filter({ hasText: "Exit 1" });
  await failedOperation.waitFor();
  assert.deepEqual(await statuses(), ["completed", "failed"]);
  await capture("failed-wait");
  await singleShot("failed-open");
  finish();
  async function checkGroupFailure(replayed = false) {
    await chat.locator(".chat-error.failed").getByText(assertion, { exact: true }).waitFor();
    assert.equal(await group.count(), 0);
    assert.equal(await operations.count(), 2);
    assert.deepEqual(await operations.first().locator("span").allTextContents(), [
      "Used",
      "Read notes.md",
    ]);
    assert.equal(await operations.first().locator("path").getAttribute("d"), wrench);
    const tops = await chat
      .locator(".chat-agent:last-of-type .chat-step, .chat-error.failed")
      .evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().top));
    assert.deepEqual(
      tops.map((y) => y - tops[0]),
      [0, 34, 68],
    );
    assert.deepEqual(await failedOperation.locator("span").allTextContents(), ["Exit 1", "bun test"]);
    assert.equal(await thinking.count(), 0);
    await singleShot(replayed ? "failed-replay" : "failed");
    await checkCommandOutput(
      running.locator('.chat-step[data-status="failed"]'),
      "single-failed",
      assertion,
      replayed,
    );
  }
  async function checkCommandOutput(
    step: typeof running,
    name: string,
    output: string,
    replayed: boolean,
  ) {
    const operation = step.locator("summary");
    await operation.click();
    const details = step.locator("pre");
    const toggle = step.getByRole("button", { name: /command output/ });
    assert.deepEqual(await details.allInnerTexts(), ["bun test"]);
    assert.equal((await details.boundingBox())!.height, 41.125);
    assert.equal((await step.boundingBox())!.height, 71.125);
    await capture(name + (replayed ? "-detail-replay" : "-detail"));
    assert.equal(await toggle.getAttribute("aria-expanded"), "false");
    if (replayed) {
      await operation.focus();
      await page.keyboard.press("Tab");
      assert(await toggle.evaluate((el) => el === document.activeElement));
      assert.equal(await toggle.evaluate((el) => getComputedStyle(el).opacity), "1");
      await capture(name + "-output-focus");
      await page.keyboard.press("Enter");
    } else {
      await operation.hover();
      assert.equal(await toggle.evaluate((el) => getComputedStyle(el).opacity), "1");
      await capture(name + "-detail-hover", true);
      await toggle.click();
    }
    await step.getByRole("button", { name: "Hide command output", expanded: true }).waitFor();
    assert.deepEqual(await details.allInnerTexts(), ["bun test", output]);
    await capture(name + (replayed ? "-output-replay" : "-output"));
    if (replayed) {
      await page.keyboard.press("Escape");
      assert.deepEqual(await details.allInnerTexts(), ["bun test"]);
      await page.keyboard.press("Space");
      await details.filter({ hasText: output }).waitFor();
    }
    await operation.click();
    await operation.click();
    assert.deepEqual(await details.allInnerTexts(), ["bun test"]);
  }
  await checkGroupFailure();
  await capture("failed");
  const beforeFailedRestart = calls.length;
  const failedReplay = assistantReplies(await restart());
  await checkGroupFailure(true);
  assert.equal(calls.length, beforeFailedRestart);
  assert.equal(failedReplay.at(-1)?.steps?.at(-1)?.exitCode, 1);
  assert.equal(failedReplay.at(-1)?.steps?.at(-1)?.output, assertion);
  await capture("failed-replay");

  await page.setViewportSize({ width: 1550, height: 824 });
  commandScenario = "read";
  await page.keyboard.press("Control+n");
  await withholdSnapshotsAfterDraft(firstPrompt);
  await input.press("Enter");
  await chat.locator(".chat-agent .chat-meta").waitFor();
  await input.fill(stopCommand);
  await input.press("Enter");
  const liveRead = heading.filter({ hasText: "Read test.ts" });
  await liveRead.getByText("Using", { exact: true }).waitFor();
  await capture("read-running");
  await running
    .locator(".chat-step pre")
    .filter({ hasText: "Fixture complete" })
    .waitFor({ state: "attached" });
  await timer.filter({ hasText: /^Working for 4s$/ }).waitFor();
  assert.deepEqual(await liveRead.locator("span").allTextContents(), ["Using", "Read test.ts"]);
  assert.equal(await thinking.count(), 0);
  assert.equal(await running.locator(".answer").count(), 0);
  await capture("read-completed");
  await running.getByText("All checks passed.").waitFor({ timeout: 8000 });
  assert.equal(await operations.getByText("Using", { exact: true }).count(), 0);
  assert.equal(await thinking.count(), 0);
  finish();
  await checkOlderReply(running);
  const readCalls = calls.length;
  const readReplay = assistantReplies(await restart());
  await checkOlderReply(running);
  assert.equal(calls.length, readCalls);
  assert.equal(readReplay[1].steps?.[0].status, "completed");
  await running.locator(".chat-work > summary").click();
  await operations.getByText("Read test.ts", { exact: true }).waitFor();
  assert.deepEqual(await operations.locator("span").allTextContents(), ["Used", "Read test.ts"]);
  assert.equal(await operations.getByText("Using", { exact: true }).count(), 0);

  // Distinguish an update to an earlier tool from one first seen after the answer.
  await page.setViewportSize({ width: 1550, height: 1080 });
  await page.keyboard.press("Control+n");
  await withholdSnapshotsAfterDraft(lateFailure);
  const firstTurn = chat.locator(".chat-agent").first();
  async function checkLate(row: typeof firstTurn, withEarlier: boolean) {
    await row.locator(".chat-meta").waitFor();
    const external = row.locator(":scope > .chat-work-list > .chat-step > summary.failed");
    await external.waitFor();
    assert.deepEqual(await external.locator("span").allTextContents(), ["Exit 2", "bun run lint"]);
    assert.equal(await row.locator(":scope > .chat-work-list + .answer").count(), 1);
    assert.equal(await row.locator(".chat-work").count(), withEarlier ? 1 : 0);
    if (withEarlier) {
      assert.equal(await row.locator(".chat-work + .chat-work-list").count(), 1);
      assert.equal(await row.locator(":scope > .answer").innerText(), firstReport);
      assert.equal(await row.locator(".chat-work .chat-work-message").textContent(), "Checking search.");
      assert.equal(await row.getByText("Checking search.", { exact: true }).isVisible(), false);
      assert.equal(await row.locator(".chat-work .chat-step").count(), 2);
      assert.equal(await row.getByText("Exit 1", { exact: true }).isVisible(), false);
    }
    assert.equal(await timer.count(), 0);
  }
  async function checkLiveOrder() {
    await running.getByText(firstReport, { exact: true }).waitFor();
    await timer.waitFor();
    assert.equal(await fold.count(), 0);
    assert.equal(await group.count(), 0);
    assert.deepEqual(
      await running
        .locator(".chat-work-list > *")
        .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-status") ?? row.textContent)),
      ["completed", "Checking search.", "failed", firstReport, "failed"],
    );
  }
  await input.press("Enter");
  await checkLiveOrder();
  await capture("late-live");
  const activeLateCalls = calls.length;
  await page.reload();
  await checkLiveOrder();
  assert.equal(calls.length, activeLateCalls);
  const firstSave = waitForSnapshot(firstReport);
  finish();
  await checkLate(firstTurn, true);
  const firstSnapshot = await firstSave;
  assert.equal(firstSnapshot.answerStepIndex, 2);
  assert.deepEqual(firstSnapshot.workMessages, [
    { stepIndex: 1, text: "Checking search.", commentary: true },
  ]);
  assert.deepEqual(
    firstSnapshot.steps?.map((step) => step.name),
    ["Preparing workspace", "Command", "Command"],
  );
  await capture("late-failure");
  await fold.click();
  await running.getByText("Exit 1", { exact: true }).waitFor();
  await running.getByText("Exit 2", { exact: true }).click();
  await running.getByRole("button", { name: "Show command output" }).click();
  await running.locator("pre").filter({ hasText: "Lint failed" }).waitFor();
  await capture("late-failure-open");
  await fold.click();
  await input.fill(onlyLateFailure);
  await input.press("Enter");
  await running.getByText(secondReport, { exact: true }).waitFor();
  const secondSave = waitForSnapshot(secondReport);
  finish();
  await checkLate(running, false);
  assert.equal((await secondSave).answerStepIndex, 0);
  await capture("late-zero");
  const callsBeforeReplay = calls.length;
  const recoveredLate = assistantReplies(await restart());
  assert.equal(calls.length, callsBeforeReplay);
  assert.deepEqual(
    recoveredLate.map((m) => m.answerStepIndex),
    [2, 0],
  );
  assert.deepEqual(recoveredLate[0].steps, firstSnapshot.steps);
  assert.deepEqual(recoveredLate[0].workMessages, firstSnapshot.workMessages);
  await checkLate(firstTurn, true);
  await checkLate(running, false);
  const replayedLint = firstTurn.locator("details.chat-step").filter({ hasText: "bun run lint" });
  assert.equal(await replayedLint.evaluate((node) => node.hasAttribute("open")), false);
  await capture("late-replay");
  await replayedLint.locator("summary").click();
  assert.deepEqual(await replayedLint.locator("pre").allInnerTexts(), ["bun run lint"]);
  await replayedLint.getByRole("button", { name: "Show command output" }).click();
  await replayedLint.getByText("Lint failed", { exact: true }).waitFor();
  await capture("late-replay-output");
  await replayedLint.locator("summary").click();
  await firstTurn.locator(".chat-work > summary").click();
  await firstTurn.getByText("Exit 1", { exact: true }).waitFor();
  await capture("late-replay-open");

  // Match the W Code ACP fixture, including its lone failed tool and late lint error.
  await page.setViewportSize({ width: 1550, height: 1440 });
  await page.keyboard.press("Control+n");
  await withholdSnapshotsAfterDraft(firstPrompt);
  await input.press("Enter");
  await running.locator(".chat-meta").waitFor();
  await input.fill(loneFailure);
  await input.press("Enter");
  await heading.getByText("Thinking", { exact: true }).waitFor();
  assert.equal(await thinking.count(), 1);
  assert.deepEqual(await statuses(), ["failed"]);
  await capture("lone-wait");
  await heading.click();
  await operations.getByText("Exit 1", { exact: true }).waitFor();
  await capture("lone-open");
  finish();
  await chat.locator(".chat-error").getByText(assertion, { exact: true }).waitFor();
  assert.equal(await group.count(), 0);
  await operations.getByText("Exit 1", { exact: true }).waitFor();
  await capture("lone-failed");
  await input.fill(reportBeforeLint);
  await input.press("Enter");
  await running.locator(":scope > .answer").getByText(firstReport, { exact: true }).waitFor();
  await capture("late-answer");
  finish();
  await heading.getByText("Thinking", { exact: true }).waitFor();
  await running.locator(".chat-step + .chat-work-message + .chat-tool-group").waitFor();
  await capture("late-wait");
  finish();
  await fold.waitFor();
  await running
    .locator(".chat-work + .chat-work-list + .answer")
    .getByText(firstReport, { exact: true })
    .waitFor();
  await running.getByText("Exit 2", { exact: true }).waitFor();
  await capture("late-finished");
  await fold.click();
  await running.getByText("Read notes.md", { exact: true }).waitFor();
  await capture("late-open");
  await fold.click();

  await input.fill(progressPrompt);
  await input.press("Enter");
  const prose = running.locator(".chat-work-message");
  await prose.getByText("Checking names.", { exact: true }).waitFor();
  const workTexts = ["Checking tags.", "Search is ready.", "Checking names."];
  assert.deepEqual(await prose.allTextContents(), workTexts);
  assert.equal(await prose.locator("strong").innerText(), "tags");
  await capture("messages-live");
  finish();
  await fold.waitFor();
  await running.locator(":scope > .answer").getByText("Both fields match.", { exact: true }).waitFor();
  assert.equal(await prose.first().isVisible(), false);
  await fold.click();
  assert.deepEqual(await prose.allTextContents(), workTexts);
  assert.equal(await group.count(), 0);
  assert.equal(await operations.count(), 2);
  await capture("messages-folded-open");
  await fold.click();
  for (const prompt of [commentaryOnly, commentaryError, commentaryStop]) {
    await input.fill(prompt);
    await input.press("Enter");
    await prose.getByText("Inspecting the project.", { exact: true }).waitFor();
    assert.equal(await running.locator(".answer,.chat-work").count(), 0);
    if (prompt === commentaryStop) await title("Stop agent").click();
    else finish();
    await running.locator(".chat-meta").waitFor();
    await prose.getByText("Inspecting the project.", { exact: true }).waitFor();
    assert.equal(await running.locator(".answer,.chat-work").count(), 0);
    if (prompt === commentaryError)
      await chat.locator(".chat-error.failed").last().getByText(assertion, { exact: true }).waitFor();
    if (prompt === commentaryStop) await chat.getByText("Stopped by user", { exact: true }).waitFor();
  }
  await capture("messages-only");
  const messageCalls = calls.length;
  const replayMessages = assistantReplies(await restart());
  assert.equal(calls.length, messageCalls);
  assert.deepEqual(
    replayMessages.slice(-3).map((m) => [m.text, m.workMessages]),
    Array(3).fill(["", [{ stepIndex: 0, text: "Inspecting the project.", commentary: true }]]),
  );
  assert.equal(
    await chat
      .locator(".chat-work-message")
      .getByText("Inspecting the project.", { exact: true })
      .count(),
    3,
  );
  const earlierReply = chat.locator(".chat-agent").filter({ hasText: "Both fields match." });
  await earlierReply.locator(".chat-work > summary").click();
  assert.deepEqual(await earlierReply.locator(".chat-work-message").allTextContents(), workTexts);
  await capture("messages-replay");
  // Match the W Code ACP read/message/read sequence. Explicit commentary and
  // a subsequent running status are separate events in the replica protocol.
  await page.keyboard.press("Control+n");
  await withholdSnapshotsAfterDraft(firstPrompt);
  await input.press("Enter");
  await running.locator(".chat-meta").waitFor();
  await input.fill(betweenReads);
  await input.press("Enter");
  await heading.getByText("Read src/search.ts", { exact: true }).waitFor();
  const betweenCalls = calls.length;
  await capture("between-read");
  finish();
  async function checkProgress(resumed: boolean) {
    await prose.getByText("Checking tags.", { exact: true }).waitFor();
    if (resumed) await thinking.waitFor();
    assert.equal(await group.count(), 0);
    assert.deepEqual(await operations.locator("span").allTextContents(), ["Used", "Read src/search.ts"]);
    assert.equal(await running.locator(".chat-step + .chat-work-message:last-child").count(), 1);
    assert.equal(await timer.count(), 1);
    assert.equal(await thinking.count(), resumed ? 1 : 0);
  }
  await checkProgress(false);
  await capture("between-message");
  finish();
  await checkProgress(true);
  await capture("between-resumed");
  await page.reload();
  await checkProgress(true);
  await capture("between-reload");
  finish();
  await heading.getByText("Read src/project.ts", { exact: true }).waitFor();
  assert.equal(await group.count(), 1);
  assert.equal(await thinking.count(), 0);
  await capture("between-next");
  finish();
  await fold.waitFor();
  await running.getByText("Both fields match.", { exact: true }).waitFor();
  await fold.click();
  await capture("between-expanded");
  const afterReads = assistantReplies(await restart()).at(-1)!;
  assert.deepEqual(afterReads.workMessages, [
    { stepIndex: 1, commentary: true, text: "Checking **tags**." },
  ]);
  assert.equal(afterReads.text, "Both fields match.");
  assert.equal(calls.length, betweenCalls);
  await fold.click();
  assert.equal(await group.count(), 0);
  assert.equal(await running.locator(".chat-step + .chat-work-message + .chat-step").count(), 1);
  assert.equal(await thinking.count(), 0);
  await capture("between-replay");
  // Each response is bound to the current request. A consent does not carry
  // forward to the next request, even within a single turn.
  await page.keyboard.press("Control+n");
  await permissions.click();
  await page.getByRole("menuitemradio", { name: "Supervised", exact: true }).click();
  await input.fill(consentPrompt);
  await input.press("Enter");
  await running.getByText("Waiting for a choice.", { exact: true }).waitFor();
  await input.fill("Keep this unsent draft");
  finish();
  await checkApproval("Edit\nsrc/first.ts");
  await approve.click();
  await approval.getByText("Edit\nsrc/second.ts", { exact: true }).waitFor();
  await checkApproval("Edit\nsrc/second.ts");
  assert.deepEqual(decisions, [true]);
  await decline.click();
  await running.getByText("Decisions received.", { exact: true }).waitFor();
  await input.waitFor();
  assert.deepEqual(decisions, [true, false]);
  assert.equal(await draftOf(input), "Keep this unsent draft");
  assert.equal(calls.at(-1)?.access, "approval-required");
  await title("Stop agent").waitFor({ state: "detached" });
  await input.fill(cancelPrompt);
  await input.press("Enter");
  await chat.getByText("Waiting for a choice.", { exact: true }).nth(1).waitFor();
  finish();
  await checkApproval("Edit\nsrc/first.ts");
  await title("Stop agent").click();
  await chat.getByText("Stopped by user", { exact: true }).waitFor();
  await input.waitFor();
  assert.deepEqual(decisions, [true, false, false]);
  await page.keyboard.press("Control+n");
  await title("Select agent and model").click();
  await title("Claude Code").click();
  await txt("Opus 5.5").click();
  await page.keyboard.press("Escape");
  for (const prompt of [questionsPrompt, skipQuestions, stopQuestions]) {
    await input.fill(prompt);
    await input.press("Enter");
    await running.getByText("Checking options.", { exact: true }).waitFor();
    const savedDraft = page.waitForResponse(
      (res) =>
        res.url().endsWith("/api/persist") &&
        res.request().postDataJSON()[0].threads[0].draft === keptDraft,
    );
    await input.fill(keptDraft);
    await savedDraft;
    const questionCalls: number = calls.length;
    finish();
    await checkQuestions();
    if (prompt === questionsPrompt) {
      await page.reload();
      await checkQuestions();
      assert.deepEqual(await questions.locator("strong").allTextContents(), ["Fields"]);
      const names = questions.getByRole("checkbox", { name: "Names" });
      assert.equal(await names.getAttribute("aria-description"), "Match project names");
      assert(await questions.getByText("Match project names", { exact: true }).isVisible());
      await names.press("Space");
      await page.keyboard.press("Tab");
      await page.keyboard.press("Space");
      assert(await questions.getByRole("checkbox", { name: "Tags" }).isChecked());
      const notes = questions.getByRole("textbox", { name: "Search which fields?" });
      await notes.fill("Notes");
      await notes.press("Enter");
      await questions.getByText("Query", { exact: true }).waitFor();
      assert(await submitAnswers.isDisabled());
      await questions.getByRole("textbox", { name: "What is the query?" }).fill("Orbit");
      await page.keyboard.press("Tab");
      assert(await submitAnswers.evaluate((el) => el === document.activeElement));
      await capture("questions-ready");
      await page.keyboard.press("Enter");
      await running.getByText("Search options received.", { exact: true }).waitFor();
    } else if (prompt === skipQuestions) {
      await questions.getByRole("textbox", { name: "Search which fields?" }).fill("Unsubmitted");
      for (const name of ["Next", "Attach files", "Skip"]) {
        await page.keyboard.press("Tab");
        const button = questions.getByRole("button", { name });
        assert(await button.evaluate((el) => el === document.activeElement));
      }
      assert(
        await skip.evaluate(
          (el) => el === document.activeElement && getComputedStyle(el).opacity === "1",
        ),
      );
      await page.keyboard.press("Enter");
      await running.getByText("Selection skipped.", { exact: true }).waitFor();
    } else {
      await title("Stop agent").click();
      await chat.getByText("Stopped by user", { exact: true }).waitFor();
    }
    await input.waitFor();
    await title("Stop agent").waitFor({ state: "detached" });
    assert.equal(await draftOf(input), keptDraft);
    assert(await input.evaluate((el) => el === document.activeElement));
    assert.equal(calls.length, questionCalls);
    assert.equal(await chat.locator(".chat-context").isVisible(), true);
    if (prompt !== skipQuestions)
      await capture(prompt === questionsPrompt ? "questions-answered" : "questions-stopped");
  }

  // Conversation rewind. Checkpoints need a Git workspace.
  {
    assert.equal(Bun.spawnSync(["git", "init", "-q"], { cwd: project.root }).exitCode, 0);
    const projectSource = await Bun.file(join(project.root, "src/project.ts")).text();
    const onDisk = async (path: string) => {
      const file = Bun.file(join(project.root, path));
      return (await file.exists()) ? file.text() : null;
    };
    const [outline, startNotes, tagType, , listSteps, numberSteps, , nextRelease, summarize] =
      rewindTurns.map(([text]) => text);
    const userRows = chat.locator(".chat-user");
    const userRow = (text: string) => userRows.filter({ hasText: text }).last();
    const rewindDialog = page.locator("dialog.wc-confirm");
    const rewindButtons = rewindDialog.locator(".wc-confirm-actions button");
    const restoreFiles = rewindDialog.getByRole("button", { name: "Rewind and Restore Files" });
    const keepFiles = rewindDialog.getByRole("button", { name: "Rewind and Keep Files" });
    const rewindCopy = async () => (await rewindDialog.locator("p").first().innerText()).split("\n\n");
    const heading = (turns: string) => `Rewind “${outline}” by ${turns}?`;
    const removes =
      "This removes the selected turn and all later turns from the conversation and provider history. External actions and separate provider memory remain.";
    // Shown instead when the provider has no message to resume its session at.
    const restarts =
      "This removes the selected turn and all later turns from the conversation. The next request starts a new provider session with the kept conversation as text, shortened when it is long. External actions and separate provider memory remain.";
    // The resume arguments of a request, by default the latest one.
    const resumeArgs = (request = rewindArgs.length) => {
      const args = rewindArgs[request - 1];
      return args.includes("--resume") ? args.slice(args.indexOf("--resume")) : [];
    };
    const liveTurns = () => rewindStatuses().filter((status) => status !== "rolled_back").length;
    const failures = chat.locator(".chat-error").filter({ hasText: rewindFailure });
    const rewindThread = (state: State) => state.threads.find((t) => t.title === outline)!;
    function rewindStatuses() {
      const db = new Database(project.database, { readonly: true });
      try {
        return db
          .query<{ status: string }, []>(
            "SELECT status FROM turns WHERE session='rewind-session' ORDER BY started,rowid",
          )
          .all()
          .map((row) => row.status);
      } finally {
        db.close();
      }
    }
    async function rewindSend(text: string) {
      const reply = "Rewind reply " + (rewindArgs.length + 1) + ".";
      const failed = await failures.count();
      await input.fill(text);
      await input.press("Enter");
      if (text === rewindExit || text === rewindTool) await failures.nth(failed).waitFor();
      else await chat.getByText(reply, { exact: true }).waitFor();
      if (text !== rewindHold) await title("Stop agent").waitFor({ state: "detached" });
      return reply;
    }
    async function openRewind(text: string, action: string, turns: string) {
      const row = userRow(text);
      await row.scrollIntoViewIfNeeded();
      await row.hover();
      await row.getByLabel(action, { exact: true }).click();
      await page.getByRole("alertdialog", { name: heading(turns), exact: true }).waitFor();
    }
    await page.keyboard.press("Control+n");
    await title("Select agent and model").click();
    await title("Claude Code").click();
    // The new thread already shows this model in its header.
    await page
      .getByRole("dialog", { name: "Choose model" })
      .getByRole("option", { name: "Opus 5.5" })
      .click();
    await page.keyboard.press("Escape");
    for (const [text] of rewindTurns.slice(0, 4)) await rewindSend(text);
    assert.deepEqual(resumeArgs(1), []);
    for (const request of [2, 3, 4])
      assert.deepEqual(resumeArgs(request), ["--resume", "rewind-session"]);

    // A running turn refuses the rewind without opening the confirmation.
    await userRow(startNotes).hover();
    await userRow(startNotes).getByLabel("Rewind Conversation", { exact: true }).click();
    const refusal = chat
      .getByRole("alert")
      .filter({ hasText: "Finish or stop pending turns before rewinding." });
    await refusal.waitFor();
    assert.equal(await rewindDialog.count(), 0);
    await capture("rewind-busy");
    await refusal.getByRole("button").click();
    finish();
    await title("Stop agent").waitFor({ state: "detached" });
    assert.deepEqual(
      [await onDisk("notes.md"), await onDisk("CHANGELOG.md"), await onDisk("src/project.ts")],
      ["three", "# Changes\n", "export type Project = {};\n"],
    );

    await userRow(startNotes).hover();
    assert.deepEqual(
      (
        await userRow(startNotes)
          .locator(".chat-meta button")
          .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-label")))
      ).slice(-3),
      ["Use in draft", "Edit from Here", "Rewind Conversation"],
    );
    await capture("rewind-actions", true);
    await openRewind(startNotes, "Rewind Conversation", "3 turns");
    assert.deepEqual(await rewindButtons.allTextContents(), [
      "Cancel",
      "Rewind and Restore Files",
      "Rewind and Keep Files",
    ]);
    assert(await rewindButtons.first().evaluate((el) => el === document.activeElement));
    assert.deepEqual(await rewindCopy(), [
      startNotes,
      removes,
      "Restoring files returns 3 recorded files in orbit to the contents from before these turns. If one was edited since, nothing is restored or rewound.",
    ]);
    await rewindDialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    const rewindBox = (await rewindDialog.boundingBox())!;
    assert.deepEqual([rewindBox.x, rewindBox.width], [541, 468]);
    await capture("rewind-modal");
    await page.keyboard.press("Escape");
    await rewindDialog.waitFor({ state: "detached" });
    assert.equal(await userRows.count(), 4);
    assert.deepEqual(rewindStatuses(), Array(4).fill("completed"));

    // The same choice from the keyboard: W Code's command, then its two pickers.
    const pickerRows = async (name: string) => {
      const rows = page.getByRole("dialog", { name, exact: true }).getByRole("option");
      await rows.first().waitFor();
      return rows.evaluateAll((rows) =>
        rows.map((row) => [...row.children].map((part) => part.textContent)),
      );
    };
    await input.focus();
    await page.keyboard.press("Control+Shift+p");
    await page.getByRole("combobox").fill("Rewind, Fork or Start a Side Chat");
    await page.keyboard.press("Enter");
    assert.deepEqual(await pickerRows(outline), [
      ["Edit from Here"],
      ["Rewind Conversation"],
      ["Fork from Response"],
      ["Ask in a Side Chat"],
    ]);
    await capture("rewind-picker");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    assert.deepEqual(await pickerRows("Rewind Conversation"), [
      [rewindHold, "Turn 4"],
      [tagType, "Turn 3"],
      [startNotes, "Turn 2"],
      [outline, "Turn 1"],
    ]);
    const messageFilter = page.getByRole("combobox", { name: "Rewind Conversation" });
    assert.equal(await messageFilter.getAttribute("placeholder"), "Rewind to before a sent message");
    await capture("rewind-messages");
    await messageFilter.fill(startNotes);
    await page.keyboard.press("Enter");
    await page.getByRole("alertdialog", { name: heading("3 turns"), exact: true }).waitFor();
    assert(await rewindButtons.first().evaluate((el) => el === document.activeElement));
    await page.keyboard.press("Escape");
    await rewindDialog.waitFor({ state: "detached" });
    assert(await input.evaluate((el) => el === document.activeElement));

    // A restore can fail after later turns were already put back. history.test.ts covers
    // the host. Here its error is simulated, and an open editor must show the disk again.
    await chat.locator(".chat-changes button").filter({ hasText: "notes.md" }).last().click();
    const notes = page.getByRole("textbox", { name: "Code editor, notes.md", exact: true });
    await notes.waitFor();
    assert.equal(await notes.inputValue(), "three");
    const partial =
      "Conflict: src/project.ts changed on disk. The conversation was not rewound. Undo the files already restored in Turn history.";
    await page.route(
      "**/api/rewindThread",
      async (route) => {
        await Bun.write(join(project.root, "notes.md"), "two");
        await route.fulfill({ status: 500, body: partial });
      },
      { times: 1 },
    );
    await openRewind(startNotes, "Rewind Conversation", "3 turns");
    await restoreFiles.click();
    await rewindDialog.getByRole("alert").getByText(partial).waitFor();
    await page.waitForFunction(
      (editor) => (editor as HTMLTextAreaElement).value === "two",
      await notes.elementHandle(),
    );
    assert.equal(await userRows.count(), 4);
    await capture("rewind-partial");
    await page.keyboard.press("Escape");
    await rewindDialog.waitFor({ state: "detached" });
    await Bun.write(join(project.root, "notes.md"), "three");

    // One confirmed action removes three turns and returns their files.
    await openRewind(startNotes, "Rewind Conversation", "3 turns");
    const pinned = page.waitForResponse(
      (res) =>
        res.url().endsWith("/api/persist") &&
        rewindThread(res.request().postDataJSON()[0]).resumeSessionAt === "head-1",
    );
    await restoreFiles.click();
    await rewindDialog.waitFor({ state: "detached" });
    await pinned;
    assert.equal(await userRows.count(), 1);
    assert.equal(await chat.getByText("Rewind reply 2.", { exact: true }).count(), 0);
    assert.deepEqual(
      [await onDisk("notes.md"), await onDisk("CHANGELOG.md"), await onDisk("src/project.ts")],
      [null, null, projectSource],
    );
    assert.deepEqual(rewindStatuses(), ["completed", "rolled_back", "rolled_back", "rolled_back"]);
    await capture("rewind-restored");
    const reopened = rewindThread(await restart());
    assert.deepEqual(
      reopened.messages.map((m) => m.text),
      [outline, "Rewind reply 1."],
    );
    assert.deepEqual([reopened.sessionId, reopened.resumeSessionAt], ["rewind-session", "head-1"]);
    await userRow(outline).waitFor();
    assert.equal(await userRows.count(), 1);

    // The provider starts at the rewind point and exits before it writes a message. Its
    // session still ends at the removed turns, so the next request resumes there again.
    const pinnedArgs = ["--resume", "rewind-session", "--resume-session-at", "head-1"];
    await rewindSend(rewindExit);
    assert.deepEqual(resumeArgs(), pinnedArgs);
    await page.route("**/api/persist", (route) => route.fulfill({ json: true }));
    await rewindSend(rewindExit);
    assert.deepEqual(resumeArgs(), pinnedArgs);
    // The same after the app closed with that turn unsaved.
    const exited = rewindThread(await restart());
    assert.deepEqual([exited.sessionId, exited.resumeSessionAt], ["rewind-session", "head-1"]);
    await userRow(rewindExit).waitFor();
    assert.equal(await userRows.count(), 3);
    const listReply = await rewindSend(listSteps);
    assert.deepEqual(resumeArgs(), pinnedArgs);
    // That request wrote a message. The one after it must not rewind again.
    const numberReply = await rewindSend(numberSteps);
    assert.deepEqual(resumeArgs(), ["--resume", "rewind-session"]);

    // A rewound turn offers Undo for the files the rewind put back, and no Restore.
    const turnHistory = page.getByRole("region", { name: "Turn history" });
    const turnPicker = turnHistory.getByLabel("Select turn");
    async function pickTurn(text: string) {
      if (!(await turnHistory.count())) {
        await input.focus();
        await page.keyboard.press("Control+Shift+p");
        await page.getByRole("combobox").fill("Turn history");
        await page.keyboard.press("Enter");
      }
      await turnPicker.click();
      await page.getByRole("option").filter({ hasText: text }).click();
      return await turnPicker.innerText();
    }
    assert.match(await pickTurn(tagType), / · rewound$/);
    await turnHistory.getByText(/^claude · rewound · /).waitFor();
    await turnHistory.getByRole("button", { name: "Undo restore", exact: true }).first().waitFor();
    await turnHistory.getByRole("button", { name: "Undo all restores" }).waitFor();
    assert.equal(await turnHistory.getByRole("button", { name: /^Restore/ }).count(), 0);
    await capture("rewind-turn-history");
    assert.doesNotMatch(await pickTurn(numberSteps), /rewound/);
    await turnHistory.getByRole("button", { name: "Restore file", exact: true }).waitFor();
    await title("Close diff").click();

    // A later edit refuses the restore with nothing changed. Keeping files still rewinds.
    await Bun.write(join(project.root, "notes.md"), "edited by hand");
    const beforeConflict = rewindStatuses();
    await openRewind(numberSteps, "Edit from Here", "one turn");
    assert.deepEqual(await rewindCopy(), [
      numberSteps,
      removes,
      "The message returns to your draft without sending it.",
      "Restoring files returns one recorded file in orbit to the contents from before this turn. If one was edited since, nothing is restored or rewound.",
    ]);
    await restoreFiles.click();
    await rewindDialog.getByRole("alert").getByText("Conflict: notes.md changed on disk").waitFor();
    assert.equal(await onDisk("notes.md"), "edited by hand");
    assert.equal(await userRows.count(), 5);
    assert.deepEqual(rewindStatuses(), beforeConflict);
    await capture("rewind-conflict");
    await page.route("**/api/persist", (route) => route.fulfill({ json: true }));
    await keepFiles.click();
    await rewindDialog.waitFor({ state: "detached" });
    assert.equal(await draftOf(input), numberSteps);
    assert(await input.evaluate((el) => el === document.activeElement));
    assert.equal(await userRows.count(), 4);
    assert.equal(await onDisk("notes.md"), "edited by hand");
    assert.deepEqual(rewindStatuses(), [...beforeConflict.slice(0, -1), "rolled_back"]);
    await capture("rewind-edit-draft");

    // The app closed before the client saved the shorter transcript. Journal recovery
    // keeps the turn gone and drops the session that still remembers it.
    const recovered = rewindThread(await restart());
    assert.deepEqual(
      recovered.messages.flatMap((m) => (m.role === "error" ? [] : m.text)),
      [outline, "Rewind reply 1.", rewindExit, rewindExit, listSteps, listReply],
    );
    assert.equal(recovered.sessionId, undefined);
    await userRow(listSteps).waitFor();
    assert.equal(await userRows.count(), 4);
    assert.match(await pickTurn(numberSteps), / · rewound$/);
    await turnHistory
      .getByText("This turn was rewound with its files kept. Restore is no longer offered.")
      .waitFor();
    assert.equal(await turnHistory.getByRole("button", { name: /Restore|Undo/i }).count(), 0);
    await title("Close diff").click();
    await rewindSend(numberSteps);
    assert.deepEqual(resumeArgs(), []);
    assert(rewindSent.at(-1)!.startsWith("Earlier conversation for context:\n"));
    assert(rewindSent.at(-1)!.includes("\n\nuser: " + outline));
    assert(rewindSent.at(-1)!.includes(listReply) && !rewindSent.at(-1)!.includes(numberReply));

    // The newest kept turn has no recorded message. The session is dropped, never resumed whole.
    const legacyReply = await rewindSend(rewindLegacy);
    const nextReply = await rewindSend(nextRelease);
    assert.deepEqual(resumeArgs(), ["--resume", "rewind-session"]);
    await openRewind(nextRelease, "Rewind Conversation", "one turn");
    assert.deepEqual(await rewindButtons.allTextContents(), ["Cancel", "Rewind and Keep Files"]);
    assert.deepEqual(await rewindCopy(), [
      nextRelease,
      restarts,
      "Files will stay as they are. The selected turn recorded no file changes to restore.",
    ]);
    await capture("rewind-keep-only");
    await keepFiles.click();
    await rewindDialog.waitFor({ state: "detached" });
    await rewindSend(summarize);
    assert.deepEqual(resumeArgs(), []);
    assert(rewindSent.at(-1)!.includes("user: " + rewindLegacy + "\n\nassistant: " + legacyReply));
    assert(!rewindSent.at(-1)!.includes(nextReply));

    // The newest kept turn failed during a tool call. Its last message is no safe place
    // to resume at, so the session is dropped as well.
    await rewindSend(rewindTool);
    await rewindSend(nextRelease);
    assert.deepEqual(resumeArgs(), ["--resume", "rewind-session"]);
    await openRewind(nextRelease, "Rewind Conversation", "one turn");
    assert.equal((await rewindCopy())[1], restarts);
    await keepFiles.click();
    await rewindDialog.waitFor({ state: "detached" });
    await rewindSend(summarize);
    assert.deepEqual(resumeArgs(), []);
    assert(rewindSent.at(-1)!.includes("user: " + rewindTool));

    // Rewinding to the first message starts over without a session or earlier context.
    await openRewind(outline, "Rewind Conversation", liveTurns() + " turns");
    await keepFiles.click();
    await rewindDialog.waitFor({ state: "detached" });
    await txt("What should we build in orbit?").waitFor();
    assert.equal(await userRows.count(), 0);
    await rewindSend(outline);
    assert.deepEqual(resumeArgs(), []);
    assert(!rewindSent.at(-1)!.includes("Earlier conversation"));

    // A fresh session ends the old one, and its rewind point with it. The next session
    // can exit before it writes a message and is still resumed whole.
    await rewindSend(listSteps);
    await openRewind(listSteps, "Rewind Conversation", "one turn");
    await keepFiles.click();
    await rewindDialog.waitFor({ state: "detached" });
    await title("Thread actions").click();
    await page.getByRole("menuitem", { name: "Start fresh provider session" }).click();
    await rewindSend(rewindExit);
    assert.deepEqual(resumeArgs(), []);
    await rewindSend(summarize);
    assert.deepEqual(resumeArgs(), ["--resume", "rewind-session"]);
  }
  assert.deepEqual(errors, []);
  console.log(
    "Chat demo passed. Verified W Midnight styles, mentions, attachments, folders, secrets, restore, stream, queue, stop, model, approval, user input, changes, fork, command activity, journal replay and conversation rewind.",
  );
} finally {
  await browser.close();
  host.close();
  await rm(project.profile, { recursive: true, force: true });
}
