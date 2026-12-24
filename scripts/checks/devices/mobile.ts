// Run after build:web, and after `bun run web` in apps/mobile. The phone app runs in a browser of a
// phone's size, against real hosts with a fake agent, a real relay and a fake push service, all in
// this process on loopback. Screenshots go to the folder given, or artifacts/mobile.
import { Database } from "bun:sqlite";
import { chromium, type Page } from "playwright";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { startHost } from "../../../packages/host";
import type { Push } from "../../../packages/remote/alerts";
import { startRelay } from "../../../packages/remote/relay";
import { remoteStore } from "../../../packages/remote/store";
import type { AccessAction, AccessReply } from "../../../packages/remote/types";
import { fixture } from "../../fixtures/fixture";

const shots = resolve(process.argv[2] ?? "artifacts/mobile");
await mkdir(shots, { recursive: true });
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
                { label: "Menu", description: "Less clutter" },
              ],
            },
          ],
        });
        emit({ type: "text", value: "It goes into the " + Object.values(answers!)[0] + "." });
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
  await shot(phone, "6-question");
  await button(phone, "Send answer").click();
  await phone.getByText("It goes into the Menu.").waitFor();

  await button(phone, "Changes").click();
  await row("search.ts").click();
  await phone.getByText(/limit = 25/).waitFor();
  await shot(phone, "7-changes");
  await button(phone, "Back").click();
  await button(phone, "Back").click();
  await button(phone, "Back").click();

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
  await button(phone, "Studio, switch computer").waitFor();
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
}
