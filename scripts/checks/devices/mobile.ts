// Run after build:web, and after `bun run web` in apps/mobile. The phone app runs in a browser of a
// phone's size, against real hosts with a fake agent, a real relay and a fake push service, all in
// this process on loopback. Screenshots go to the folder given, or artifacts/mobile.
import { Database } from "bun:sqlite";
import { chromium, type Page } from "playwright";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import assert from "node:assert/strict";
import { fakeProgram } from "../../../packages/agents/fixtures/program";
import { startHost } from "../../../packages/host";
import type { Push } from "../../../packages/remote/alerts";
import { startRelay } from "../../../packages/remote/relay";
import { remoteStore } from "../../../packages/remote/store";
import type { AccessAction, AccessReply } from "../../../packages/remote/types";
import { fixture } from "../../fixtures/fixture";

const shots = resolve(process.argv[2] ?? "artifacts/mobile");
await mkdir(shots, { recursive: true });
// Stand-ins for the CLIs. Nothing here may reach the ones of this computer, or their sign-ins.
const clis = await mkdtemp(join(tmpdir(), "wcb-clis-"));
for (const name of ["claude", "codex"]) await fakeProgram(clis, name, name, "account");
process.env.PATH = clis + delimiter + process.env.PATH;
process.env.CLAUDE_CONFIG_DIR = process.env.CODEX_HOME = join(clis, "home");
const accessKey = "a-key-only-for-this-script";
const relay = startRelay({ accessKey, port: 0 });
const pushes: Push[] = [];
let onPush = (_: Push) => {};
const nextPush = () => new Promise<Push>((resolve) => (onPush = resolve));

async function machine(label: string) {
  const project = await fixture();
  const db = new Database(project.database);
  remoteStore(db).save({ label });
  db.close();
  const git = async (...args: string[]) => {
    const identity = ["-c", "user.name=Test", "-c", "user.email=test@example.invalid"];
    const done = Bun.spawn(["git", "-C", project.root, ...identity, ...args], { stdout: "ignore" });
    assert.equal(await done.exited, 0);
  };
  await git("init", "-q", "-b", "main");
  await git("add", ".");
  await git("commit", "-qm", "Start");
  const file = join(project.root, "src/search.ts");
  await Bun.write(file, (await Bun.file(file).text()).replace("limit = 10", "limit = 25"));
  const host = startHost({
    ...project,
    assets: resolve("dist"),
    connect: {},
    remote: {
      profile: project.profile,
      bind: { lan: "127.0.0.1", port: 0 },
      exec: async () => ({ code: 1, stdout: "", stderr: "" }),
      push: async (sent) => {
        pushes.push(...sent);
        for (const push of sent) onPush(push);
        return sent.map(() => ({ gone: false }));
      },
    },
    async run({ prompt, ask }, emit) {
      const asked = prompt.split("Current request:\n").at(-1)!;
      if (asked.includes("tests")) {
        emit({ type: "text", value: "I'll run the tests first.", commentary: true });
        const { allow } = await ask!({
          id: "a1",
          name: "Command",
          detail: "bun test src/search.test.ts",
        });
        const step = { id: "s1", name: "Command", detail: "bun test src/search.test.ts" };
        if (allow)
          emit({ type: "tool", value: { ...step, status: "completed", output: "12 pass\n0 fail" } });
        emit({
          type: "text",
          startsMessage: true,
          value: allow
            ? "All **12 tests** pass.\n\n| Suite | Tests |\n| --- | --- |\n| search | 9 |\n| tags | 3 |\n\n```ts\nsearchProjects(projects, { query: ' maps ' });\n```\n\n- It trims the query\n- It checks `tags` too"
            : "I left the tests alone.",
        });
        return;
      }
      if (asked.includes("filter")) {
        const { answers } = await ask!({
          id: "q1",
          name: "Question",
          detail: "",
          questions: [
            {
              header: "Filter",
              question: "Where should the filter go?",
              options: [
                { label: "Toolbar", description: "Always in view" },
                { label: "Menu", description: "Less clutter", ...{ preview: "- Name\n- **Tag**" } },
              ],
            },
            { question: "What is it called?" },
          ],
        });
        const [place, name] = Object.values(answers!);
        emit({ type: "text", value: `${name} goes into the ${place}.` });
        return;
      }
      if (asked.includes("deploy")) {
        // What gap-approvals adds to a request, and to the reply.
        const lasting = { session: "every use of deploy", project: { id: "p", tool: "deploy" } };
        const request = { id: crypto.randomUUID(), name: "W Code tool deploy", detail: "{}" };
        const reply = await ask!({ ...request, ...lasting });
        emit({ type: "text", value: "Reply: " + JSON.stringify(reply) });
        return;
      }
      emit({ type: "text", value: "Done with: " + asked });
    },
  });
  const access = async (action: AccessAction): Promise<AccessReply> => {
    const response = await fetch(host.origin + "/api/access", {
      method: "POST",
      headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
      body: JSON.stringify([action]),
    });
    if (!response.ok) throw Error(await response.text());
    return response.json();
  };
  return { ...project, host, access };
}

const headers = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "*",
};
/** The network as a phone has it. Its apps are no page of another origin, and no browser rule stops them. */
function phoneNetwork(target: string) {
  type Wire = { far: WebSocket };
  const seen: string[] = [];
  const server = Bun.serve<Wire>({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(request, server) {
      const { pathname, search } = new URL(request.url);
      seen.push(pathname + search);
      if (request.method === "OPTIONS") return new Response(null, { headers });
      const protocols = request.headers.get("sec-websocket-protocol")?.split(", ");
      if (protocols) {
        const far = new WebSocket(target.replace("http", "ws") + pathname + search, protocols);
        const upgraded = server.upgrade(request, {
          data: { far },
          headers: { "sec-websocket-protocol": protocols[0] },
        });
        return upgraded ? undefined : new Response(null, { status: 400 });
      }
      const sent = new Headers(request.headers);
      for (const name of ["origin", "referer", "host", "sec-fetch-site", "accept-encoding"])
        sent.delete(name);
      const answer = await fetch(target + pathname + search, {
        method: request.method,
        headers: sent,
        body: request.body,
        signal: request.signal,
      });
      return new Response(answer.body, {
        status: answer.status,
        headers: { ...Object.fromEntries(answer.headers), ...headers },
      });
    },
    websocket: {
      open(near) {
        near.data.far.onmessage = ({ data }) => void near.send(data);
        near.data.far.onclose = ({ code }) => near.close(code === 1006 ? 1011 : code);
      },
      message() {},
      close: (near) => near.data.far.close(),
    },
  });
  return { server, seen, url: "http://127.0.0.1:" + server.port };
}
const app = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    const { pathname } = new URL(request.url);
    return new Response(Bun.file(join("apps/mobile/dist", pathname === "/" ? "index.html" : pathname)));
  },
});

const desk = await machine("Desk");
const studio = await machine("Studio");
const browser = await chromium.launch();
const errors: string[] = [];
const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name, exact: typeof name === "string" });
async function shot(page: Page, name: string) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    // A sheet that opens starts to fade in a frame after the click.
    for (let i = 0; i < 2; i++) await new Promise(requestAnimationFrame);
    await Promise.allSettled(document.getAnimations().map(({ finished }) => finished));
  });
  await page.screenshot({ path: join(shots, name + ".png") });
}
const watched = (page: Page) => {
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => errors.push(error.message));
  return page;
};
const network: ReturnType<typeof phoneNetwork>[] = [];
const workbench = watched(
  await browser.newPage({ viewport: { width: 1450, height: 950 }, reducedMotion: "reduce" }),
);
const phone = watched(
  await browser.newPage({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    reducedMotion: "reduce",
  }),
);
const row = (title: string) => button(phone, new RegExp("^" + title));
const message = phone.getByLabel("Message", { exact: true });
const touch = await phone.context().newCDPSession(phone);
/** A finger that goes left over a row, as a share of the screen's width. */
async function swipe(title: string, part: number) {
  const box = (await row(title).boundingBox())!;
  const at = (x: number) => [{ x, y: box.y + box.height / 2 }];
  const from = box.x + box.width - 20;
  await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at(from) });
  for (let i = 1; i <= 8; i++)
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: at(from - (box.width * part * i) / 8),
    });
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}
async function attach(from: string, ...files: { name: string; mimeType: string; buffer: Buffer }[]) {
  await button(phone, "Attach files").click();
  const [chooser] = await Promise.all([phone.waitForEvent("filechooser"), row(from).click()]);
  await chooser.setFiles(files);
}
async function pairWith(link: string, connect: string) {
  await phone.getByLabel("Address or pairing link").fill(link);
  await button(phone, "Continue").click();
  await button(phone, connect).waitFor();
}
try {
  // The computer allows its local network and shows a code.
  await workbench.goto(desk.host.url);
  await workbench.locator(".threadbar").getByRole("button", { name: "Add keyboard shortcuts" }).click();
  await workbench.keyboard.press("Control+k");
  const command = workbench.getByRole("combobox", { name: "Type a command", exact: true });
  await command.fill("W Connect");
  await command.press("Enter");
  await button(workbench, "Sharing & access").first().click();
  await button(workbench, "Local network").click();
  await workbench.locator('[aria-pressed="true"]', { hasText: "Local network" }).waitFor();
  const { code } = await desk.access({ type: "code" });
  const link = code!.links.find(({ url }) => url.startsWith("http://127.0.0.1:"))!.url;
  const near = phoneNetwork(new URL(link).origin);
  network.push(near);

  await phone.goto(app.url.href);
  await button(phone, "Scan the code").waitFor();
  await shot(phone, "1-start");
  await pairWith("8.8.8.8:4173#nothing", "Continue");
  await phone.getByRole("alert").waitFor();
  await pairWith(near.url + "/pair#" + new URL(link).hash.slice(1), "Connect without encryption");
  await phone.getByText("Desk", { exact: true }).waitFor();
  await shot(phone, "2-not-encrypted");
  await button(phone, "Connect without encryption").click();
  await row("Improve project search").waitFor();
  await phone.getByText("Connected · Not encrypted").waitFor();
  await shot(phone, "3-threads");

  // Reading, sending, approving and answering.
  await row("Improve project search").click();
  await phone.getByText("An empty query returns the first ten projects").waitFor();
  await message.fill("Now run the tests");
  await button(phone, "Send").click();
  await phone.getByRole("group", { name: "Approval required" }).waitFor();
  await shot(phone, "4-approval");
  await button(phone, "Approve").click();
  await phone.getByText("It trims the query", { exact: true }).waitFor();
  await button(phone, "1 step").click();
  await phone.getByText("12 pass").waitFor();
  await shot(phone, "5-answer");
  await message.fill("Add a filter");
  await button(phone, "Send").click();
  await phone.getByRole("radio", { name: /^Menu/ }).click();
  await phone.getByText("Tag", { exact: true }).waitFor();
  await shot(phone, "6-question");
  await button(phone, "Next").click();
  // Another screen in between loses no answer.
  await button(phone, "Back").click();
  await row("Improve project search").click();
  await phone.getByText("2 of 2").waitFor();
  await phone.getByLabel("Answer to: What is it called?").fill("Finder");
  await button(phone, "Send answer").click();
  await phone.getByText("Finder goes into the Menu.").waitFor();
  await message.fill("Now deploy");
  await button(phone, "Send").click();
  await button(phone, "Always allow in this project").waitFor();
  await shot(phone, "6-always-allow");
  await button(phone, "Always allow this session").click();
  await phone.getByText('Reply: {"allow":true,"remember":"session"}').waitFor();
  await message.fill("Now deploy again");
  await button(phone, "Send").click();
  await button(phone, "Cancel").click();
  await phone.getByText("Stopped", { exact: true }).waitFor();

  await button(phone, "Menu").click();
  await shot(phone, "7-menu");
  await row("Changes").click();
  await row("search.ts").click();
  await phone.getByText(/limit = 25/).waitFor();
  await shot(phone, "7-changes");
  await button(phone, "Back").click();
  await button(phone, "Back").click();

  // The thread's folder: through its folders, by name and by what is written.
  await button(phone, "Menu").click();
  await row("Files").click();
  await row("src/").click();
  await row("project.ts").click();
  await phone.getByText("export interface Project").waitFor();
  await button(phone, "Back").click();
  await button(phone, "Back").click();
  await phone.getByLabel("Search files").fill("matches");
  await row("function matches").click();
  await phone.getByText("function matches(project: Project, term: string) {").waitFor();
  await shot(phone, "7-file");
  await button(phone, "Back").click();
  await phone.getByLabel("Search files").fill("search");
  await row("search.ts").waitFor();
  await shot(phone, "7-files");
  await button(phone, "Back").click();

  // Files go along: a photo as a copy with a preview, short text in the message, the rest as copies.
  const photo = await workbench.screenshot({ type: "jpeg" });
  await attach("Photos", { name: "Kitchen.jpg", mimeType: "image/jpeg", buffer: photo });
  await button(phone, "Remove Kitchen.jpg").waitFor();
  await attach(
    "Files",
    { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("Paint it blue") },
    { name: "plan.bin", mimeType: "", buffer: Buffer.alloc(3_000_000) },
    { name: "wrong.txt", mimeType: "text/plain", buffer: Buffer.from("Not this") },
  );
  await button(phone, "Remove wrong.txt").click();
  await message.fill("Look at these");
  await shot(phone, "7-attached");
  await button(phone, "Send").click();
  await phone.getByText(/^Done with: Look at these/).waitFor();
  assert.equal(await button(phone, /^Remove /).count(), 0);
  await phone.getByText(/Attached image "Kitchen.jpg" is saved at/).waitFor();
  await shot(phone, "7-sent-files");
  await button(phone, "Back").click();

  // A search opens the thread at the message it found.
  const search = phone.getByLabel("Search threads");
  await search.fill("ignoring case");
  await phone.getByText("1 match", { exact: true }).waitFor();
  await shot(phone, "7-search");
  await row("Improve project search").click();
  const found = phone.getByText(/checks both project names and tags/);
  await found.waitFor();
  await phone.waitForFunction(() => {
    const at = [...document.querySelectorAll("div")]
      .filter((item) => item.textContent?.includes("checks both project names and tags"))
      .at(-1)!
      .getBoundingClientRect();
    return at.top > 60 && at.bottom < innerHeight - 60;
  });
  await shot(phone, "7-found");
  await button(phone, "Back").click();
  await button(phone, "Clear").click();

  // A short swipe shows the actions, and a long one settles. Both can be taken back.
  await swipe("Refine dark mode", 0.35);
  await button(phone, "Snooze").waitFor();
  await shot(phone, "7-swipe");
  await button(phone, "Snooze").click();
  await row("Until I wake it").click();
  await phone.getByText("Snoozed", { exact: true }).waitFor();
  await button(phone, "Undo").click();
  await phone.getByText("Snoozed", { exact: true }).waitFor({ state: "detached" });
  await swipe("Refine dark mode", 0.85);
  await phone.getByText("Settled: Refine dark mode").waitFor();
  await button(phone, "Show settled · 1").waitFor();
  await shot(phone, "7-settled");
  await button(phone, "Undo").click();
  await row("Refine dark mode").waitFor();

  // A new thread, with what was picked.
  await button(phone, "New thread").click();
  await message.fill("Tidy the readme");
  await row("Agent").click();
  await row("Claude Code").click();
  await row("Permissions").click();
  await shot(phone, "8-permissions");
  await row("Supervised").click();
  await shot(phone, "9-new-thread");
  await button(phone, "Start").click();
  await phone.getByText("Done with: Tidy the readme").waitFor();
  await phone.getByText(/ · Supervised$/).waitFor();
  await button(phone, "Back").click();

  // Alerts need the user's yes on both sides.
  await button(phone, "Settings").click();
  await phone.getByRole("switch", { name: "Alerts from Desk" }).click();
  await phone.getByText(/^This phone is ready\./).waitFor();
  await shot(phone, "10-alerts");
  const alertButton = workbench.getByRole("group", { name: "Phone alerts" }).getByRole("button");
  await alertButton.getByText("On", { exact: true }).click();
  await workbench
    .locator('[aria-label="Phone alerts"] [aria-pressed="true"]', { hasText: "On" })
    .waitFor();
  await shot(workbench, "11-computer");
  await button(phone, "Back").click();
  const finished = nextPush();
  await row("Refine dark mode").click();
  await message.fill("A secret plan");
  await button(phone, "Send").click();
  const push = await finished;
  assert.deepEqual([push.title, push.body], ["W Code", "An agent finished."]);
  assert.doesNotMatch(JSON.stringify(push), /secret|dark mode|orbit/i);
  await button(phone, "Back").click();
  await phone.evaluate((detail) => dispatchEvent(new CustomEvent("alert-tap", { detail })), push.data);
  await phone.getByText("Done with: A secret plan").waitFor();
  await button(phone, "Back").click();

  // A second computer, through a relay that only passes sealed bytes on.
  await studio.access({ type: "relay", url: relay.url, key: accessKey });
  const relayed = await studio.access({ type: "code" });
  await button(phone, "Desk, switch computer").click();
  await row("Add a computer").click();
  await pairWith(relayed.code!.links.find(({ kind }) => kind === "relay")!.url, "Connect");
  await shot(phone, "12-relay");
  await button(phone, "Connect").click();
  // The threads of both are in one list, until it is limited to one of them.
  await button(phone, "All computers, switch computer").waitFor();
  await phone.getByText("2 connected · Not encrypted").waitFor();
  assert.equal(await row("Build the activity feed").count(), 2);
  await phone.getByText("orbit · Studio").first().waitFor();
  await shot(phone, "12-all-computers");
  await button(phone, "New thread").click();
  await row("Computer").click();
  await row("Studio").click();
  await shot(phone, "12-new-thread");
  await button(phone, "Back").click();
  await button(phone, "All computers, switch computer").click();
  await row("Studio").click();
  await row("Build the activity feed").click();
  await message.fill("Hello from far away");
  await button(phone, "Send").click();
  await phone.getByText("Done with: Hello from far away").waitFor();
  await button(phone, "Back").click();
  await button(phone, "Studio, switch computer").click();
  await shot(phone, "13-computers");
  await row("Desk").click();
  await phone.getByText("Connected · Not encrypted").waitFor();

  // The computer takes the access back.
  const [device] = (await desk.access({ type: "snapshot" })).devices;
  await desk.access({ type: "revoke", id: device.id });
  await phone.getByText("Desk ended this phone's access. Pair again to use it.").waitFor();
  await button(phone, "Studio, switch computer").waitFor();
  await shot(phone, "14-revoked");
  const kept = await phone.evaluate(() => JSON.stringify({ ...sessionStorage }));
  assert.ok(!kept.includes("Desk"), "Nothing of that computer stays on the phone");
  const before = pushes.length;
  await workbench.locator(".threadbar").getByRole("button", { name: "Add keyboard shortcuts" }).click();
  const composer = workbench.getByLabel("Message agent");
  await composer.fill("After the phone is gone");
  await composer.press("Enter");
  await workbench.getByText("Done with: After the phone is gone", { exact: true }).waitFor();
  assert.equal(pushes.length, before, "A revoked phone gets no alerts");

  for (const path of near.seen) assert.doesNotMatch(path, /token|pair.+/);
  assert.deepEqual(errors, []);
  console.log("The phone app works. Screenshots are in " + shots);
} catch (error) {
  await shot(phone, "failed-phone");
  await shot(workbench, "failed-workbench");
  console.error(errors);
  throw error;
} finally {
  await browser.close();
  await app.stop(true);
  for (const { server } of network) await server.stop(true);
  for (const { host, profile } of [desk, studio]) {
    await host.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
  await relay.stop();
  await rm(clis, { recursive: true, force: true });
}
