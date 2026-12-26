import { afterAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startHost } from "@w-code/server";
import type { Info } from "@w-code/contracts";
import { buildFolder, customFrontend } from "./customFrontend";
import { openDevServer, runningDevServers } from "./devServer";
import { servePicker } from "./frontendPicker";

const profile = await realpath(await mkdtemp(join(tmpdir(), "wcb-frontend-")));
afterAll(() => rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 }));
const bundled = join(profile, "bundled");
const build = join(profile, "build & co");
for (const [directory, text] of [
  [bundled, "bundled"],
  [build, "custom"],
]) {
  await mkdir(directory);
  await Bun.write(join(directory, "index.html"), text);
}

test("only a folder with index.html counts as a build", () => {
  expect(buildFolder(build)).toBe(build);
  for (const path of [profile, join(profile, "missing"), join(build, "index.html")])
    expect(() => buildFolder(path)).toThrow("index.html");
});

const refuse = async () => false;
test("stopping the trusted frontend cancels reconnect and discards late startup", async () => {
  const root = join(profile, "late-start");
  await mkdir(root);
  const server = "http://127.0.0.1:1234";
  const publicKey = "checkout";
  const lost = Promise.withResolvers<void>();
  const reconnect = Promise.withResolvers<AbortSignal>();
  const closed = Promise.withResolvers<void>();
  const connection = { server, publicKey, closed: lost.promise, close: () => closed.resolve() };
  let attempts = 0;
  const reloads: string[] = [];
  const frontend = customFrontend(
    root,
    () => reloads.push("reload"),
    async (_, key, signal) => {
      if (++attempts === 1) return connection;
      expect(key).toBe(publicKey);
      reconnect.resolve(signal!);
      return new Promise(() => {});
    },
  );
  expect(await frontend.use(server, refuse)).toBeTrue();
  lost.resolve();
  const pending = await reconnect.promise;
  frontend.stop();
  await closed.promise;
  expect(pending.aborted).toBeTrue();
  const late = Promise.withResolvers<typeof connection>();
  let discarded = false;
  const restarted = customFrontend(
    root,
    () => reloads.push("reload"),
    () => late.promise,
  );
  const starting = restarted.start();
  restarted.stop();
  late.resolve({
    ...connection,
    close: () => {
      discarded = true;
    },
  });
  await starting;
  expect(discarded).toBeTrue();
  expect(restarted.current).toBeUndefined();
  expect(reloads).toEqual([]);
});
/** What a new start of the app shows. */
async function restart(reload = () => {}) {
  const frontend = customFrontend(profile, reload);
  await frontend.start();
  frontend.stop();
  return frontend;
}
test("the chosen build is remembered until it is restored, and a missing or moved one stands aside", async () => {
  const first = customFrontend(profile, () => {});
  expect(await first.use(build, refuse)).toBeTrue();
  first.stop();
  expect(await restart()).toMatchObject({ saved: build, current: { directory: build } });
  await expect(first.use("build", refuse)).rejects.toThrow("full path");

  await rm(join(build, "index.html"));
  expect(await restart()).toMatchObject({ saved: build, current: undefined });
  await Bun.write(join(build, "index.html"), "custom");

  // The saved path now leads to another folder than the trusted one.
  const link = join(profile, "link");
  await symlink(build, link, process.platform === "win32" ? "junction" : "dir");
  await Bun.write(join(profile, "custom-frontend.json"), JSON.stringify({ directory: link }));
  expect(await restart()).toMatchObject({ saved: link, current: undefined });

  await Bun.write(join(profile, "custom-frontend.json"), "{ broken");
  expect(await restart()).toMatchObject({ saved: undefined, current: undefined });

  const frontend = customFrontend(profile, () => {});
  await frontend.use(build, refuse);
  frontend.restore();
  expect(frontend).toMatchObject({ saved: undefined, current: undefined });
  expect((await restart()).saved).toBeUndefined();
});

test("a running host swaps the page it serves and keeps its address, state and token", async () => {
  const frontend = customFrontend(profile, () => {});
  const host = startHost({
    assets: bundled,
    database: join(profile, "state.sqlite"),
    windows: true,
    customFrontend: {
      get saved() {
        return frontend.saved;
      },
      get current() {
        return frontend.current;
      },
      choose: () => frontend.use(build, refuse),
      restore: () => frontend.restore(),
    },
  });
  const token = new URL(host.url).hash.slice(1);
  const page = () => fetch(host.origin);
  const call = async (method: string, authorization = "Bearer " + token) =>
    fetch(host.origin + "/api/" + method, {
      method: "POST",
      headers: { authorization, origin: host.origin },
      body: "[]",
    });
  const info = async (): Promise<Info> => (await call("init")).json();
  try {
    expect(await (await page()).text()).toBe("bundled");
    expect(await info()).toMatchObject({ windows: true, frontend: { active: false } });

    expect((await call("useFrontend", "Bearer guess")).status).toBe(403);
    expect(frontend.current).toBeUndefined();
    expect(await (await call("useFrontend")).json()).toBeTrue();
    expect(await (await page()).text()).toBe("custom");
    expect(await info()).toMatchObject({ windows: true, frontend: { saved: build, active: true } });

    await rm(join(build, "index.html"));
    const missing = await page();
    expect(missing.status).toBe(503);
    expect(await missing.text()).toContain("build &amp; co");
    await Bun.write(join(build, "index.html"), "custom");

    expect(await (await call("restoreFrontend")).json()).toBeTrue();
    expect(await (await page()).text()).toBe("bundled");
    expect(await info()).toMatchObject({ windows: true, frontend: { active: false } });
  } finally {
    await host.close();
  }
});

async function devServer() {
  const server = Bun.spawn([process.execPath, "apps/web/scripts/dev.ts"], {
    cwd: join(import.meta.dir, "../../.."),
    env: { ...process.env, WCB_PROFILE: profile },
    stdout: "pipe",
  });
  let printed = "";
  for await (const text of server.stdout.pipeThrough(new TextDecoderStream())) {
    printed += text;
    const url = /hot reload: (\S+)/.exec(printed)?.[1];
    if (url) return { process: server, url };
  }
  throw Error("The dev server stopped: " + printed);
}

test("a dev server's address shows its page, and the page returns when the same checkout serves it again", async () => {
  let dev = await devServer();
  const reloaded = Promise.withResolvers<void>();
  const frontend = customFrontend(profile, () => reloaded.resolve());
  const host = startHost({
    assets: bundled,
    database: join(profile, "server.sqlite"),
    customFrontend: {
      get current() {
        return frontend.current;
      },
      choose: refuse,
      restore: () => frontend.restore(),
    },
  });
  try {
    expect(await runningDevServers(profile)).toEqual([
      { server: dev.url, root: join(import.meta.dir, "../../..") },
    ]);
    for (const other of [dev.url + "/path", "http://example.com:5873", host.origin])
      expect(await openDevServer(other)).toBeUndefined();
    await expect(frontend.use(host.origin, refuse)).rejects.toThrow("bun run dev:web");
    expect(frontend.saved).toBeUndefined();

    expect(await frontend.use(dev.url.replace("127.0.0.1", "localhost") + "/", refuse)).toBeTrue();
    expect(frontend).toMatchObject({ saved: dev.url, current: { server: dev.url, connected: true } });
    const page = await fetch(host.origin);
    expect(page.headers.get("content-security-policy")).toContain(dev.url.replace("http", "ws"));
    const html = await page.text();

    // The build is the authority on the order of the stylesheets.
    const built = join(profile, "built");
    const entry = join(import.meta.dir, "../../web/src/main.tsx");
    const build = Bun.spawn([process.execPath, "build", entry, "--target=browser", "--outdir=" + built]);
    expect(await build.exited).toBe(0);
    const names = (css: string) =>
      [...css.matchAll(/^\/\* (\S+\.css) \*\//gm)].map(([, name]) => name.split("/").at(-1));
    const sheets = await Promise.all(
      [...html.matchAll(/href="(\/_bun\/asset\/[^"]+\.css)"/g)].map(async ([, path]) =>
        names(await (await fetch(host.origin + path)).text()),
      ),
    );
    const css = await Bun.file(join(built, "main.css")).text();
    expect(sheets.flat()).toEqual([...names(css), "style.css"]);

    const client = await fetch(host.origin + /src="(\/client\/[^"]+)"/.exec(html)![1]);
    const code = await client.text();
    expect(code).toContain(dev.url.replace("http", "ws") + "/_bun/hmr");
    expect(code).not.toContain('"/_bun/hmr"');
    for (const path of ["/inter.woff2", "/claude.svg", "/i18n/de.json"])
      expect((await fetch(host.origin + path)).status).toBe(200);
    expect((await fetch(host.origin + "/..%2fpackage.json")).status).toBe(404);

    dev.process.kill();
    await dev.process.exited;
    dev = await devServer();
    await reloaded.promise;
    expect(await (await fetch(host.origin)).text()).toContain('src="/client/');

    // A new checkout at the same address has another key.
    const file = join(profile, "custom-frontend.json");
    await Bun.write(file, JSON.stringify({ ...(await Bun.file(file).json()), publicKey: "other" }));
    expect(await restart()).toMatchObject({ saved: dev.url, current: undefined });
    const asked: string[] = [];
    const changed = customFrontend(profile, () => {});
    expect(await changed.use(dev.url, async (server) => asked.push(server) < 0)).toBeFalse();
    expect(changed.current).toBeUndefined();
    expect(asked).toEqual([dev.url]);

    dev.process.kill();
    await dev.process.exited;
    expect(await runningDevServers(profile)).toEqual([]);
  } finally {
    dev.process.kill();
    frontend.restore();
    await host.close();
  }
}, 30_000);

test("the picker offers running servers, keeps what was typed and closes once a frontend is used", async () => {
  const used: string[] = [];
  const grown: number[] = [];
  let closed = 0;
  const running = { server: "http://127.0.0.1:5873", root: "C:\\code\\<fork>" };
  const picker = servePicker({
    servers: async () => [running],
    browse: async () => undefined,
    use: async (source) => {
      used.push(source);
      if (source === "wrong") throw Error("No <server> answers");
      return source !== "declined";
    },
    grow: (by) => grown.push(by),
    close: () => closed++,
  });
  const press = (action: string, form: Record<string, string>) =>
    fetch(picker.url + action, { method: "POST", body: new URLSearchParams(form) });
  try {
    const page = await (await fetch(picker.url)).text();
    expect(page).toContain('value="http://127.0.0.1:5873"');
    expect(page).toContain("C:\\code\\&lt;fork&gt;");
    expect((await fetch(new URL("/", picker.url))).status).toBe(404);

    expect(await (await press("browse", { source: "typed" })).text()).toContain('value="typed"');
    expect(await (await press("select", { source: "typed", server: running.server })).text()).toContain(
      'aria-pressed="true"',
    );
    const refused = await (await press("use", { source: " wrong " })).text();
    expect(refused).toContain("No &lt;server&gt; answers");
    expect(refused).toContain('value="wrong"');
    expect(await (await press("use", { source: "declined" })).text()).toContain('value="declined"');
    expect((await press("grow", { by: "-42" })).status).toBe(204);
    expect(grown).toEqual([-42]);
    expect(closed).toBe(0);
    expect((await press("use", { source: running.server })).status).toBe(204);
    expect(closed).toBe(1);
    expect((await press("cancel", { source: "" })).status).toBe(204);
    expect(closed).toBe(2);
    expect(used).toEqual(["wrong", "declined", running.server]);
  } finally {
    picker.stop();
  }
});
