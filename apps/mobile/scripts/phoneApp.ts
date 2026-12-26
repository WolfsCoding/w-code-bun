// The phone app in a browser of a phone's size, for its checks. They run after build:web, and after
// `bun run web` in apps/mobile, against real hosts in their own process on loopback.
import assert from "node:assert/strict";
import { Database } from "bun:sqlite";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { chromium, type Page } from "playwright";
import { fakeProgram } from "@w-code/agents/fixtures/program";
import { startHost, type HostOptions } from "@w-code/server";
import type { PushSender } from "@w-code/remote/alerts";
import { remoteStore } from "@w-code/remote/store";
import type { AccessAction, AccessReply } from "@w-code/remote/types";
import { fixture } from "@w-code/testing/fixture";
import { repoPath } from "@w-code/testing/repo";

const headers = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "*",
};
/** Answers a call in place of the host, or leaves it to it. */
export type Stand = (method: string, args: any[]) => unknown;
/**
 * The network as a phone has it. Its apps are no page of another origin, and no browser rule stops them.
 * With `own`, the address of the host's own window, the built-in browser answers as if it were open to
 * phones, which the host does not do yet.
 */
export function phoneNetwork(target: string, stand?: Stand, own?: string) {
  const isOwn = (pathname: string) => !!own && pathname === "/api/browser";
  type Wire = { far: WebSocket; early?: (string | Uint8Array<ArrayBuffer>)[] };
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
        const far = isOwn(pathname)
          ? ownSocket(new URL(own!))
          : new WebSocket(target.replace("http", "ws") + pathname + search, protocols);
        far.binaryType = "arraybuffer";
        const upgraded = server.upgrade(request, {
          data: { far, early: [] },
          headers: { "sec-websocket-protocol": protocols[0] },
        });
        return upgraded ? undefined : new Response(null, { status: 400 });
      }
      const body = await request.arrayBuffer();
      if (stand && request.headers.get("content-type")?.startsWith("application/json")) {
        const args = JSON.parse(new TextDecoder().decode(body));
        const answer = Array.isArray(args) && (await stand(pathname.replace("/api/", ""), args));
        if (answer !== undefined && answer !== false) return Response.json(answer, { headers });
      }
      const sent = new Headers(request.headers);
      for (const name of ["origin", "referer", "host", "sec-fetch-site", "accept-encoding"])
        sent.delete(name);
      const answer = await fetch(target + pathname + search, {
        method: request.method,
        headers: sent,
        body: request.method === "GET" ? undefined : body,
        signal: request.signal,
      });
      if (own && pathname === "/api/init" && answer.ok)
        return Response.json({ ...((await answer.json()) as object), browser: true }, { headers });
      return new Response(answer.body, {
        status: answer.status,
        headers: { ...Object.fromEntries(answer.headers), ...headers },
      });
    },
    websocket: {
      open(near) {
        const { far } = near.data;
        const pass = () => {
          for (const data of near.data.early ?? []) far.send(data);
          near.data.early = undefined;
        };
        if (far.readyState === WebSocket.OPEN) pass();
        else far.onopen = pass;
        far.onmessage = ({ data }) => void near.send(data);
        far.onclose = ({ code, reason }) => near.close(code === 1006 ? 1011 : code, reason);
      },
      message({ data: { far, early } }, message) {
        const data = typeof message === "string" ? message : new Uint8Array(message);
        if (early) early.push(data);
        else far.send(data);
      },
      close: (near) => near.data.far.close(),
    },
  });
  return { seen, url: "http://127.0.0.1:" + server.port, close: () => server.stop(true) };
}

/** The line of the host's own window to the built-in browser, which signs in with its first message. */
function ownSocket({ origin, hash }: URL) {
  const Client = WebSocket as typeof WebSocket &
    (new (url: string, options: Bun.WebSocketOptions) => WebSocket);
  const socket = new Client(origin.replace("http", "ws") + "/api/browser", { headers: { origin } });
  const send = socket.send.bind(socket);
  socket.send = (data) => {
    const isOpen = typeof data === "string" && JSON.parse(data).type === "open";
    send(isOpen ? JSON.stringify({ ...JSON.parse(data), token: hash.slice(1) }) : data);
  };
  return socket;
}

/** A host with a project, which phones can reach over its own network. */
export async function computer(
  label: string,
  { push, ...options }: Partial<HostOptions> & { push?: PushSender },
) {
  const project = await fixture();
  const db = new Database(project.database);
  remoteStore(db).save({ label });
  db.close();
  const host = startHost({
    ...project,
    assets: repoPath("dist"),
    connect: {},
    remote: {
      profile: project.profile,
      bind: { lan: "127.0.0.1", port: 0 },
      exec: async () => ({ code: 1, stdout: "", stderr: "" }),
      push,
    },
    ...options,
  });
  return {
    ...project,
    host,
    async git(...args: string[]) {
      const identity = ["-c", "user.name=Test", "-c", "user.email=test@example.invalid"];
      const done = Bun.spawn(["git", "-C", project.root, ...identity, ...args], { stdout: "ignore" });
      assert.equal(await done.exited, 0);
    },
    async access(action: AccessAction): Promise<AccessReply> {
      const response = await fetch(host.origin + "/api/access", {
        method: "POST",
        headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
        body: JSON.stringify([action]),
      });
      if (!response.ok) throw Error(await response.text());
      return response.json();
    },
    async close() {
      await host.close();
      await rm(project.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
}

/** Opens the app, and keeps its screenshots in the folder. */
export async function phoneApp(shots: string) {
  await mkdir(shots, { recursive: true });
  // Stand-ins for the CLIs. Nothing here may reach the ones of this computer, or their sign-ins.
  const clis = await mkdtemp(join(tmpdir(), "wcb-clis-"));
  for (const name of ["claude", "codex"]) await fakeProgram(clis, name, name, "account");
  process.env.PATH = clis + delimiter + process.env.PATH;
  process.env.CLAUDE_CONFIG_DIR = process.env.CODEX_HOME = join(clis, "home");
  const app = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const { pathname } = new URL(request.url);
      return new Response(
        Bun.file(join(repoPath("apps/mobile/dist"), pathname === "/" ? "index.html" : pathname)),
      );
    },
  });
  const browser = await chromium.launch();
  const errors: string[] = [];
  const watched = (page: Page) => {
    page.setDefaultTimeout(8000);
    page.on("pageerror", (error) => errors.push(error.message));
    return page;
  };
  const phone = watched(
    await browser.newPage({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      reducedMotion: "reduce",
    }),
  );
  const button = (page: Page, name: string | RegExp) =>
    page.getByRole("button", { name, exact: typeof name === "string" });
  return {
    browser,
    phone,
    url: app.url.href,
    errors,
    watched,
    button,
    row: (title: string) => button(phone, new RegExp("^" + title)),
    async shot(page: Page, name: string) {
      await page.evaluate(async () => {
        await document.fonts.ready;
        // A sheet that opens starts to fade in a frame after the click.
        for (let i = 0; i < 2; i++) await new Promise(requestAnimationFrame);
        await Promise.allSettled(document.getAnimations().map(({ finished }) => finished));
      });
      await page.screenshot({ path: join(shots, name + ".png") });
    },
    async pairWith(link: string, connect: string) {
      await phone.getByLabel("Address or pairing link").fill(link);
      await button(phone, "Continue").click();
      await button(phone, connect).waitFor();
    },
    async close() {
      await browser.close();
      await app.stop(true);
      await rm(clis, { recursive: true, force: true });
    },
  };
}
