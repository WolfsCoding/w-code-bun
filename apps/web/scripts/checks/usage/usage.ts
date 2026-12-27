// Run after build:web. The button below the threads opens one Usage dialog for every project and
// thread: totals, the chart, the breakdowns and the provider limits. The composer's ring shows the
// limit of the thread's model and lists those of its provider. Screenshots go to the folder given, or artifacts/usage.
import { chromium } from "playwright";
import { mkdir, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Database } from "bun:sqlite";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { createThread } from "../../../src/app/state";
import { startHost } from "@w-code/server";
import { runAgentWith } from "@w-code/agents";
import { claudeResets } from "@w-code/agents/claudeResets";
import { readLimitsWith } from "@w-code/agents/limits";
import type { Thread } from "@w-code/contracts";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/usage");
await mkdir(shots, { recursive: true });
const project = await fixture();
const orbit = await realpath(project.root);
const comet = join(await realpath(project.profile), "comet");
await mkdir(comet, { recursive: true });
await Bun.write(join(comet, "README.md"), "# Comet\n");

// A profile from before turns were recorded by the host: two folders, each with its own row,
// and the usage only on the saved messages. One of them has no date.
const day = 86400000;
const now = Date.now();
const db = new Database(project.database);
const saved: { threads: Thread[] } = JSON.parse(
  db.query<{ data: string }, [string]>("SELECT data FROM projects WHERE root=?").get(orbit)!.data,
);
const answers = saved.threads[0].messages.filter((message) => message.role === "assistant");
Object.assign(answers[0], {
  turnId: "old-1",
  createdAt: now - 20 * day,
  usage: { input: 800, output: 200 },
});
Object.assign(answers[1], {
  turnId: "old-2",
  createdAt: now - 3 * day,
  usage: { input: 4000, output: 1000, cachedInput: 1000, reasoning: 400 },
});
saved.threads[1].messages = [
  { role: "user", text: "Which shortcuts are taken?" },
  { role: "assistant", text: "Ctrl+K and Ctrl+P.", usage: { input: 300, output: 200 } },
];
db.run("UPDATE projects SET data=? WHERE root=?", [JSON.stringify(saved), orbit]);
const { project: _, ...launch } = createThread("claude", { project: "" });
db.run("INSERT INTO projects VALUES (?,?)", [
  comet,
  JSON.stringify({
    ...saved,
    current: null,
    threads: [
      {
        ...launch,
        title: "Plan the launch",
        tabs: [],
        active: "",
        messages: [
          { role: "user", text: "When is the launch window?" },
          {
            role: "assistant",
            text: "It opens on the fifth.",
            turnId: "old-3",
            createdAt: now - 2 * day,
            usage: {
              input: 2000,
              output: 500,
              cachedInput: 1500,
              cacheWrite: 100,
              model: "claude-test-1",
            },
          },
        ],
      },
    ],
  }),
]);
db.close();

// What the weekly Codex window has used. Until it is set, no CLI reports a limit.
let weekly: number | undefined;
let credits = 2;
let fable = 1;
let reads = 0;
const fake = repoPath("packages/agents/src/fixtures/fake-cli.ts");
const host = startHost({
  database: project.database,
  assets: repoPath("dist"),
  run: (input, emit) => runAgentWith(input, emit, [process.execPath, fake, input.provider, "usage"]),
  // Made up, in dollars per token. The turns that name no model have no price.
  prices: async (models) =>
    Object.fromEntries(
      models
        .filter((model) => model)
        .map((model) => [model, { input: 0.001, output: 0.01, cacheRead: 0.0001, cacheWrite: 0.002 }]),
    ),
  redeem: async (provider, option) => {
    if (provider === "claude") {
      assert.equal(option, "fable_a");
      fable--;
      return "reset";
    }
    credits--;
    weekly = 0;
    return "reset";
  },
  // Codex is made up for this script, and Claude's answer comes from the fake CLI through the
  // real reader. The app itself asks the installed CLIs.
  limits: async (signal) => {
    reads++;
    return weekly === undefined
      ? []
      : [
          {
            provider: "codex",
            checkedAt: Date.now(),
            resets: { count: credits, expiresAt: Date.now() + 12 * day },
            windows: [
              { label: "Session", usedPercent: 38, minutes: 300, resetsAt: Date.now() + 2 * 3600000 },
              { label: "Weekly", usedPercent: weekly, minutes: 10080, resetsAt: Date.now() + 3 * day },
            ],
          },
          ...(await readLimitsWith(
            (provider) =>
              provider === "claude" ? [process.execPath, fake, provider, "limits"] : undefined,
            signal,
            async () =>
              claudeResets({
                eligible: true,
                grants: [
                  { id: "weekly_a", type: "weekly", resets_left: 1, usable_now: true },
                  { id: "fable_a", gives_back_weekly: true, resets_left: fable, usable_now: true },
                ],
              }),
          )),
        ];
  },
});
const browser = await chromium.launch();
const errors: string[] = [];
try {
  const page = await browser.newPage({ viewport: { width: 1450, height: 900 }, locale: "en-US" });
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/init", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: { ...(await response.json()), providers: { codex: true, claude: true } },
    });
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(host.url);

  const bar = page.locator(".threadbar");
  const usage = page.getByRole("dialog", { name: "Usage", exact: true });
  const idle = page.getByRole("heading", { name: "What should we work on?" });
  const tooltip = page.locator(".wc-tooltip:popover-open");
  const footer = (name: string) => page.locator("footer").getByRole("button", { name, exact: true });
  const open = page
    .getByRole("navigation", { name: "Pages" })
    .getByRole("button", { name: "Usage", exact: true });
  const ring = page.getByRole("button", { name: /^Limits: / });
  const segment = (group: string, name: string) =>
    usage.getByRole("group", { name: group }).getByRole("button", { name, exact: true });
  const total = () => usage.locator(".us-total").getAttribute("data-tip");
  const totalIs = (tokens: string) =>
    usage.locator('.us-total[data-tip="' + tokens + ' tokens"]').waitFor();
  const provider = (name: string) =>
    usage.locator(".us-providers > div").filter({ hasText: name }).locator("b").getAttribute("data-tip");
  const line = (name: string) =>
    usage.locator('.us-line[data-provider="' + name + '"]').getAttribute("d");
  const periods = () => usage.locator(".us-hidden tbody tr").count();
  const rows = async () =>
    (await usage.locator(".us-table tbody tr").allInnerTexts()).map((text) => text.split(/\s*\n\s*|\t/));
  async function shot(name: string) {
    await page.mouse.move(2, 2);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  }
  // The ring with its tooltip, close up. The fill is the share of the conic gradient.
  async function ringShot(name: string, label: string, percent: number) {
    await page.getByRole("button", { name: "Limits: " + label, exact: true }).waitFor();
    assert.equal(
      await ring.locator("span").evaluate((el) => el.style.backgroundImage),
      "conic-gradient(currentColor " + percent + "%,var(--track) 0)",
    );
    await ring.hover();
    await tooltip.getByText(label, { exact: true }).waitFor();
    const box = (await ring.boundingBox())!;
    await page.screenshot({
      path: join(shots, name + ".png"),
      animations: "disabled",
      clip: { x: box.x - 200, y: box.y - 90, width: 440, height: 90 + box.height + 40 },
    });
    await page.mouse.move(2, 2);
    await tooltip.waitFor({ state: "hidden" });
  }
  // Limits are read again only when Refresh asks for it.
  async function refreshLimits(used: number) {
    weekly = used;
    const before = reads;
    await usage.getByRole("button", { name: "Refresh limits", exact: true }).click();
    await usage
      .locator(".us-left")
      .getByText(100 - used + "%", { exact: true })
      .waitFor();
    assert.equal(reads, before + 1);
  }
  async function send(text: string) {
    await page.getByLabel("Message agent").fill(text);
    await page.getByRole("button", { name: "Send message", exact: true }).click();
    // The agent echoes its prompt: the conversation so far, then the request.
    await page.locator(".answer").filter({ hasText: text }).waitFor();
  }

  // The button below the threads opens the dialog without a selected thread. The composer has no
  // ring while no limit is known.
  await idle.waitFor();
  assert.equal(await bar.locator("[data-thread]").count(), 6);
  assert.equal(await bar.getByRole("button", { name: "Usage", exact: true }).count(), 1);
  assert.equal(await ring.count(), 0);
  await open.click();
  await usage.getByRole("heading", { name: "Usage", exact: true }).waitFor();
  assert(await usage.evaluate((el) => el.matches(":modal")), "Usage is not a modal dialog");
  await idle.waitFor();

  // Escape, the close button and the backdrop close it. Escape hands the focus back to the button.
  await page.keyboard.press("Escape");
  await usage.waitFor({ state: "detached" });
  assert(await open.evaluate((el) => el === document.activeElement), "the button lost the focus");
  await page.keyboard.press("Enter");
  await usage.getByRole("button", { name: "Close", exact: true }).click();
  await usage.waitFor({ state: "detached" });
  await open.click();
  await usage.waitFor();
  await page.mouse.click(8, 8);
  await usage.waitFor({ state: "detached" });
  await page.keyboard.press("Control+u");
  await usage.waitFor();

  // Limits is the tab a first visit shows. The dialog remembers the last one.
  assert.equal(await segment("Usage metric", "Limits").getAttribute("aria-pressed"), "true");
  assert.equal(await usage.getByRole("group", { name: "Usage period" }).count(), 0);
  await segment("Usage metric", "Tokens").click();

  // Thirty days hold three dated turns from both projects. The undated one is named, not counted.
  assert.equal(await segment("Usage period", "30 days").getAttribute("aria-pressed"), "true");
  await totalIs("8,500");
  assert.equal(await provider("Codex"), "6,000 tokens");
  assert.equal(await provider("Claude Code"), "2,500 tokens");
  await usage
    .getByText("500 tokens from older turns have no date. They count in All time only.")
    .waitFor();
  await usage.getByRole("heading", { name: "Daily processed tokens" }).waitFor();
  assert.equal(await periods(), 30);
  assert.deepEqual(await usage.locator(".us-metrics dd").allInnerTexts(), [
    "8.50K",
    "2.50K",
    "4.20K",
    "1.70K",
    "$1.35",
  ]);
  assert.deepEqual(
    (await usage.getByRole("list", { name: "Tokens by type" }).locator("li").allInnerTexts()).map(
      (text) => text.replace(/\s+/g, " "),
    ),
    ["Input 4.20K", "Cache read 2.50K", "Cache write 100", "Thinking 400", "Other output 1.30K"],
  );
  assert.deepEqual(await rows(), [
    ["1", "Codex default", "Unpriced", "70.6%", "6K"],
    ["2", "claude-test-1", "$5.75", "29.4%", "2.50K"],
  ]);
  await segment("Usage breakdown", "Thread").click();
  assert.deepEqual(await rows(), [
    ["orbit", "Unpriced", "70.6%", "6K"],
    ["Improve project search", "Unpriced", "70.6%", "6K"],
    ["comet", "$5.75", "29.4%", "2.50K"],
    ["Plan the launch", "$5.75", "29.4%", "2.50K"],
  ]);
  await shot("01-midnight");

  // Cost ranks by the list prices. What has none is named, not counted as free.
  await segment("Usage metric", "Cost").click();
  await usage.getByRole("heading", { name: "Daily cost" }).waitFor();
  assert.equal(await usage.locator(".us-total").innerText(), "$5.75");
  await usage.getByText("The estimate leaves out 6K tokens of models without a known price.").waitFor();
  await segment("Usage breakdown", "Model").click();
  assert.deepEqual(await rows(), [
    ["1", "claude-test-1", "$5.75", "100.0%", "2.50K"],
    ["2", "Codex default", "Unpriced", "0.0%", "6K"],
  ]);
  await segment("Usage breakdown", "Thread").click();
  await segment("Usage metric", "Tokens").click();

  // The range changes the totals and the chart.
  const month = await line("codex");
  await segment("Usage period", "7 days").click();
  await totalIs("7,500");
  assert.equal(await periods(), 7);
  assert.notEqual(await line("codex"), month);
  await segment("Usage period", "All time").click();
  await totalIs("9,000");
  await usage.getByText("Includes 500 tokens from older turns that have no date.").waitFor();
  assert.deepEqual((await rows())[2], ["Add keyboard shortcuts", "Unpriced", "5.6%", "500"]);
  await segment("Usage period", "Past 24h").click();
  await totalIs("0");
  await usage.getByRole("heading", { name: "Hourly processed tokens" }).waitFor();
  assert.equal(await periods(), 24);
  await usage.getByText("No activity in this window.").waitFor();

  // The filters narrow the page to one project or one provider.
  await segment("Usage period", "30 days").click();
  await usage.getByLabel("Project", { exact: true }).click();
  await page.getByRole("option", { name: "comet", exact: true }).click();
  await totalIs("2,500");
  await usage.getByLabel("Project", { exact: true }).click();
  await page.getByRole("option", { name: "All projects", exact: true }).click();
  await usage.getByLabel("Provider", { exact: true }).click();
  await page.getByRole("option", { name: "Codex", exact: true }).click();
  await totalIs("6,000");
  assert.equal(await usage.locator('.us-line[data-provider="claude"]').count(), 0);
  await usage.getByLabel("Provider", { exact: true }).click();
  await page.getByRole("option", { name: "All providers", exact: true }).click();
  await totalIs("8,500");

  // A thread's row opens the thread, in its own project.
  await usage.getByRole("button", { name: "Plan the launch", exact: true }).click();
  await usage.waitFor({ state: "detached" });
  await footer("comet").waitFor();
  await page.getByText("It opens on the fifth.").waitFor();

  // A turn in each project raises the numbers. The host records them, so the saved messages
  // are not counted twice, here or after a reload.
  await send("comet turn");
  // The page is reloaded below, which must not come before the app has saved this selection.
  const orbitThread = await bar
    .locator("[data-thread]")
    .filter({ hasText: "Improve project search" })
    .getAttribute("data-thread");
  const selectionSaved = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/persist") &&
      response.request().postDataJSON()[0]?.current === orbitThread,
  );
  await bar.getByRole("button", { name: "Improve project search", exact: true }).click();
  await footer("orbit").waitFor();
  await send("orbit turn");
  await page.keyboard.press("Control+u");
  await totalIs("11,250");
  assert.equal(await provider("Codex"), "7,500 tokens");
  assert.equal(await provider("Claude Code"), "3,750 tokens");
  await segment("Usage breakdown", "Model").click();
  assert.deepEqual(await rows(), [
    ["1", "Codex default", "Unpriced", "53.3%", "6K"],
    ["2", "claude-test-1", "$8.50", "33.3%", "3.75K"],
    ["3", "gpt-6.3-astra", "$3.48", "13.3%", "1.50K"],
  ]);
  await segment("Usage period", "Past 24h").click();
  await totalIs("2,750");
  await segment("Usage breakdown", "Hour").click();
  assert((await rows()).length >= 1);
  await page.keyboard.press("Control+u");
  await usage.waitFor({ state: "detached" });
  await page.getByLabel("Message agent").waitFor();
  await selectionSaved;
  await page.reload();
  await footer("orbit").waitFor();
  await open.click();
  await totalIs("2,750");
  await segment("Usage period", "All time").click();
  await totalIs("11,750");
  await segment("Usage period", "30 days").click();
  await totalIs("11,250");
  await segment("Usage breakdown", "Model").click();
  await shot("02-midnight-after-turns");

  // The chart names the day and each provider's tokens under the pointer.
  const plot = (await usage.locator(".us-chart svg").boundingBox())!;
  await page.mouse.move(plot.x + plot.width - 4, plot.y + plot.height / 2);
  const tip = usage.locator(".us-tip");
  await tip.getByText("Codex").waitFor();
  assert.match(await tip.innerText(), /1\.50K/);
  assert.match(await tip.innerText(), /1\.25K/);
  await page.screenshot({ path: join(shots, "03-midnight-hover.png"), animations: "disabled" });

  await segment("Usage metric", "Cost").click();
  await usage.locator(".us-total").getByText("$11.98", { exact: true }).waitFor();
  await page.mouse.move(plot.x + plot.width - 4, plot.y + plot.height / 2);
  assert.match(await tip.innerText(), /\$2\.75[^]*\$3\.48[^]*Total[^]*\$6\.23/);
  await page.screenshot({ path: join(shots, "03-midnight-cost.png"), animations: "disabled" });
  await segment("Usage breakdown", "Day").click();
  assert.deepEqual((await rows())[0].slice(1), ["$2.75", "$3.48", "$6.23", "2.75K"]);
  await usage.locator(".scroll").evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await shot("03-midnight-cost-days");
  await segment("Usage breakdown", "Model").click();

  // Limits come from the host. Until one is read the tab says so, and Refresh asks again.
  // Claude's CLI reports a weekly window of one model next to the account's own.
  await segment("Usage metric", "Limits").click();
  await usage.getByText("No installed CLI reported its limits.").waitFor();
  await refreshLimits(71);
  const codex = usage.getByRole("region", { name: "Codex limits" });
  const left = (region: typeof codex) => region.locator(".us-left b").allInnerTexts();
  assert.deepEqual(await left(codex), ["62%", "29%"]);
  const weeklyBar = codex.getByRole("button", { name: /^Weekly: / });
  assert.match(
    (await weeklyBar.getAttribute("aria-label"))!,
    /^Weekly: 29% left, resets in (3d 0h|2d 23h), 43% of the window left, 2 reset credits banked$/,
  );
  const claude = usage.getByRole("region", { name: "Claude Code limits" });
  assert.deepEqual(await claude.getByRole("heading", { level: 4 }).allInnerTexts(), [
    "Session",
    "Fable",
  ]);
  assert.deepEqual(await left(claude), ["59%", "27%"]);
  await claude
    .getByRole("button", { name: "Fable: 27% left, 2 reset credits banked", exact: true })
    .waitFor();
  await shot("04-midnight-limits");

  // Resting on a bar shows its details, and leaving hides them. A click keeps them open.
  const details = page.getByRole("dialog", { name: "Codex Weekly", exact: true });
  await weeklyBar.hover();
  await details.getByText(/^2 banked · expires in 1[12]d /).waitFor();
  await page.mouse.move(2, 2);
  await details.waitFor({ state: "detached" });
  // The provider filter narrows this tab too.
  await usage.getByLabel("Provider", { exact: true }).click();
  await page.getByRole("option", { name: "Claude Code", exact: true }).click();
  await codex.waitFor({ state: "detached" });
  await usage.getByLabel("Provider", { exact: true }).click();
  await page.getByRole("option", { name: "All providers", exact: true }).click();

  // A banked reset is spent only after a confirmation, and the windows are read again.
  await weeklyBar.click();
  await details.waitFor();
  await details.locator("img").evaluate((img) => (img as HTMLImageElement).decode());
  await page.screenshot({ path: join(shots, "04-midnight-reset.png"), animations: "disabled" });
  const useReset = details.getByRole("button", { name: "Use reset", exact: true });
  await useReset.click();
  const confirmation = page.getByRole("alertdialog", { name: "Use a reset credit?" });
  await confirmation.waitFor();
  await page.screenshot({ path: join(shots, "04-midnight-confirm.png"), animations: "disabled" });
  await confirmation.getByRole("button", { name: "Cancel", exact: true }).click();
  await confirmation.waitFor({ state: "detached" });
  assert.equal(credits, 2);
  await weeklyBar.click();
  await useReset.click();
  await confirmation.getByRole("button", { name: "Use credit", exact: true }).click();
  await usage.getByText("Reset applied. Your windows have cleared.").waitFor();
  assert.equal(credits, 1);
  assert.deepEqual(await left(codex), ["62%", "100%"]);
  await codex.getByRole("button", { name: /^Weekly: 100% left.* 1 reset credit banked$/ }).waitFor();

  // Claude's resets differ in what they refill, so each kind has its own button.
  const fableBar = claude.getByRole("button", { name: /^Fable: / });
  const fableDetails = page.getByRole("dialog", { name: "Claude Code Fable", exact: true });
  await fableBar.click();
  await fableDetails.getByRole("button", { name: "Use Weekly reset · 1 left", exact: true }).waitFor();
  await fableDetails.locator("img").evaluate((img) => (img as HTMLImageElement).decode());
  await page.screenshot({ path: join(shots, "04-midnight-claude.png"), animations: "disabled" });
  await fableDetails.getByRole("button", { name: "Use Fable reset · 1 left", exact: true }).click();
  await confirmation
    .getByText(/^Fable reset: Refills your Fable allowance .* cannot be undone\.$/)
    .waitFor();
  await confirmation.getByRole("button", { name: "Use credit", exact: true }).click();
  await claude.getByText("Reset applied. Your windows have cleared.").waitFor();
  assert.equal(fable, 0);
  await claude.getByRole("button", { name: "Fable: 27% left, 1 reset credit banked" }).waitFor();
  await refreshLimits(71);

  // The composer's ring shows the week of the thread's account and names the session. It lists all
  // limits of the provider, and a banked reset can be used right there.
  await page.keyboard.press("Escape");
  await usage.waitFor({ state: "detached" });
  await ringShot("ring-1-weekly", "Weekly 71% used, session 38% used", 71);
  const meters = (list: typeof usage) =>
    list
      .getByRole("meter")
      .evaluateAll((all) =>
        all.map((el) => el.getAttribute("aria-label") + " " + el.getAttribute("aria-valuenow")),
      );
  const codexList = page.getByRole("dialog", { name: "Codex limits", exact: true });
  await ring.click();
  await codexList.getByText(/^1 banked · expires in 1[12]d /).waitFor();
  assert.deepEqual(await meters(codexList), ["Session 62", "Weekly 29"]);
  await shot("10-midnight-ring-codex");
  await codexList.getByRole("button", { name: "Use reset", exact: true }).click();
  await confirmation.waitFor();
  await page.keyboard.press("Escape");
  await confirmation.waitFor({ state: "detached" });
  await codexList.waitFor();
  assert.equal(credits, 1);
  await codexList.getByRole("button", { name: "Use reset", exact: true }).click();
  await confirmation.getByRole("button", { name: "Use credit", exact: true }).click();
  await codexList.getByText("Reset applied. Your windows have cleared.").waitFor();
  await codexList.getByText("No reset credits banked").waitFor();
  assert.equal(credits, 0);
  assert.deepEqual(await meters(codexList), ["Session 62", "Weekly 100"]);
  await page.keyboard.press("Escape");
  await codexList.waitFor({ state: "detached" });
  assert.equal(await ring.getAttribute("aria-label"), "Limits: Weekly 0% used, session 38% used");

  // Fable has a limit of its own. This account reports no week for the other models, so they
  // show the session.
  await bar.getByRole("button", { name: "Plan the launch", exact: true }).click();
  await ringShot("ring-2-session", "Session 41% used", 41);
  await page.locator("button.model").click();
  await page.getByRole("option", { name: /Fable 5\.2/ }).click();
  await page.keyboard.press("Escape");
  await ringShot("ring-3-fable", "Fable 73% used, session 41% used", 73);
  const claudeList = page.getByRole("dialog", { name: "Claude Code limits", exact: true });
  await ring.click();
  await claudeList.getByRole("button", { name: "Use Weekly reset · 1 left", exact: true }).waitFor();
  assert.deepEqual(await meters(claudeList), ["Session 59", "Fable 27"]);
  await shot("10-midnight-ring-claude");
  await page.mouse.click(8, 8);
  await claudeList.waitFor({ state: "detached" });
  await bar.getByRole("button", { name: "Improve project search", exact: true }).click();
  await footer("orbit").waitFor();

  // Opening the dialog again and switching its tabs reuse what the host just read.
  await open.click();
  await refreshLimits(71);
  const read = reads;
  await page.keyboard.press("Escape");
  await usage.waitFor({ state: "detached" });
  await open.click();
  await codex.locator(".us-left").getByText("29%", { exact: true }).waitFor();
  await segment("Usage metric", "Tokens").click();
  await totalIs("11,250");
  await segment("Usage metric", "Limits").click();
  await codex.locator(".us-left").getByText("29%", { exact: true }).waitFor();
  assert.equal(reads, read, "the limits were read again without a refresh");
  await refreshLimits(96);
  await page.keyboard.press("Escape");
  await usage.waitFor({ state: "detached" });
  await ringShot("ring-4-nearly-full", "Weekly 96% used, session 38% used", 96);

  // The same dialog and ring in the light theme.
  const settings = page.getByRole("dialog", { name: "Settings" });
  const closeSettings = async () => {
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await settings.waitFor({ state: "hidden" });
  };
  await page.keyboard.press("Control+,");
  await settings.getByLabel("Show usage consumed", { exact: true }).click();
  await settings.getByRole("button", { name: "Appearance", exact: true }).click();
  await settings.getByRole("button", { name: "Light", exact: true }).click();
  await page.locator('.workbench[data-theme="light"]').waitFor();
  await closeSettings();
  await ringShot("ring-5-light", "Weekly 96% used, session 38% used", 96);
  await ring.click();
  await codexList.getByText("No reset credits banked").waitFor();
  await shot("10-light-ring-codex");
  await page.keyboard.press("Escape");
  await open.click();
  await codex.locator(".us-left").getByText("96%", { exact: true }).waitFor();
  assert.match((await weeklyBar.getAttribute("aria-label"))!, /^Weekly: 96% used,/);
  assert.equal(await weeklyBar.locator(".us-fill").evaluate((el) => (el as HTMLElement).style.width), "96%");
  await shot("05-light-limits");
  await segment("Usage metric", "Tokens").click();
  await totalIs("11,250");
  await shot("06-light");
  await segment("Usage breakdown", "Thread").click();
  await usage.locator(".scroll").evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await shot("07-light-threads");

  // A narrow window stacks the summary over the chart, and a narrower one gives the dialog the
  // whole window. Neither scrolls sideways or loses the close button.
  await usage.locator(".scroll").evaluate((el) => el.scrollTo(0, 0));
  for (const width of [760, 420]) {
    await page.setViewportSize({ width, height: 900 });
    assert.equal(
      await usage.evaluate((el) =>
        [el, el.querySelector(".scroll")!].every((box) => box.scrollWidth <= box.clientWidth),
      ),
      true,
      "the dialog scrolls sideways at " + width,
    );
    const frame = (await usage.boundingBox())!;
    assert(frame.x >= 0 && frame.x + frame.width <= width, "the dialog leaves the window at " + width);
    await usage.getByRole("button", { name: "Close", exact: true }).click({ trial: true });
    await shot("08-light-narrow-" + width);
  }
  await page.setViewportSize({ width: 1450, height: 900 });

  // Archiving a project keeps its usage under its name, also what only its saved messages hold.
  await segment("Usage period", "All time").click();
  await totalIs("11,750");
  const threadsOf = await rows();
  await page.keyboard.press("Escape");
  await usage.waitFor({ state: "detached" });
  await page.keyboard.press("Control+,");
  await settings.getByRole("button", { name: "Projects", exact: true }).click();
  await settings.locator(".pj-pick").getByText("comet", { exact: true }).click();
  await settings.getByLabel("Settings content").getByRole("button", { name: "Archive", exact: true }).click();
  await settings.getByRole("button", { name: "Unarchive", exact: true }).waitFor();
  await closeSettings();
  await open.click();
  await segment("Usage breakdown", "Thread").click();
  await usage.getByText("comet (archived)").waitFor();
  assert.deepEqual(
    await rows(),
    threadsOf.map((row) => row.map((cell) => (cell === "comet" ? "comet (archived)" : cell))),
  );
  assert.equal(await total(), "11,750 tokens");
  const planned = usage.getByRole("button", { name: "Plan the launch", exact: true });
  assert(await planned.isDisabled(), "a thread of an archived project opened");
  await shot("09-light-archived-project");
  await usage.getByLabel("Project", { exact: true }).click();
  await page.getByRole("option", { name: "comet (archived)", exact: true }).click();
  await totalIs("3,750");
  await usage.getByLabel("Project", { exact: true }).click();
  await page.getByRole("option", { name: "All projects", exact: true }).click();
  // Escape closes an open list first and leaves the dialog. The app's other shortcuts rest
  // while the dialog is open.
  await usage.getByLabel("Project", { exact: true }).click();
  await page.getByRole("option", { name: "All projects", exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("option", { name: "All projects", exact: true }).waitFor({ state: "detached" });
  await page.keyboard.press("Control+,");
  await usage.waitFor();
  assert.equal(await settings.count(), 0);
  await page.keyboard.press("Escape");
  await usage.waitFor({ state: "detached" });
  await page.keyboard.press("Control+,");
  await settings.getByRole("button", { name: "Projects", exact: true }).click();
  await settings.locator(".pj-pick").getByText("comet", { exact: true }).click();
  await settings.getByRole("button", { name: "Unarchive", exact: true }).click();
  await settings.getByLabel("Settings content").getByRole("button", { name: "Archive", exact: true }).waitFor();
  await closeSettings();
  await open.click();
  await segment("Usage breakdown", "Thread").click();
  await usage.getByText("comet", { exact: true }).waitFor();
  assert(await planned.isEnabled());
  assert.deepEqual(await rows(), threadsOf);
  await segment("Usage period", "30 days").click();
  await totalIs("11,250");
  await page.keyboard.press("Escape");
  await usage.waitFor({ state: "detached" });

  // Hiding the entry in settings takes the button off the sidebar and leaves its other links.
  // The shortcut still opens the dialog.
  await page.keyboard.press("Control+,");
  await settings.getByRole("button", { name: "General", exact: true }).click();
  await settings.getByRole("button", { name: "Navigation entries", exact: true }).click();
  const hidden = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/preferences") &&
      response.request().postDataJSON()[1]?.hiddenNavigationEntries?.includes("usage"),
  );
  await settings.getByRole("checkbox", { name: "Usage", exact: true }).uncheck();
  assert((await hidden).ok());
  await closeSettings();
  await open.waitFor({ state: "detached" });
  await page
    .getByRole("navigation", { name: "Pages" })
    .getByRole("button", { name: "Issues", exact: true })
    .waitFor();
  await page.keyboard.press("Control+u");
  await totalIs("11,250");
  await page.keyboard.press("Control+u");
  await usage.waitFor({ state: "detached" });
  await page.reload();
  await footer("orbit").waitFor();
  assert.equal(await open.count(), 0);

  assert.deepEqual(errors, []);
  console.log(
    "Usage passed: the button without a thread, the composer's ring for the week, the session and Fable, a reset from its list, the dialog's ways to close, totals over two projects, ranges, filters, a thread row, fake turns, a reload, the chart's tooltip, costs, limits and their cache, a banked reset, both themes, narrow windows and the hidden entry.",
  );
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true }).catch(() => {});
}
