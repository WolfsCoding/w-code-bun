import { afterAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startHost } from "../../packages/host";
import type { Info } from "../../packages/protocol";
import { buildFolder, customFrontend } from "./customFrontend";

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

test("the chosen build is remembered until it is restored, and a missing or moved one stands aside", async () => {
  customFrontend(profile).use(build);
  expect(customFrontend(profile)).toMatchObject({ saved: build, current: build });

  await rm(join(build, "index.html"));
  expect(customFrontend(profile)).toMatchObject({ saved: build, current: undefined });
  await Bun.write(join(build, "index.html"), "custom");

  // The saved path now leads to another folder than the trusted one.
  const link = join(profile, "link");
  await symlink(build, link, process.platform === "win32" ? "junction" : "dir");
  await Bun.write(join(profile, "custom-frontend.json"), JSON.stringify({ directory: link }));
  expect(customFrontend(profile)).toMatchObject({ saved: link, current: undefined });

  await Bun.write(join(profile, "custom-frontend.json"), "{ broken");
  expect(customFrontend(profile)).toMatchObject({ saved: undefined, current: undefined });

  const frontend = customFrontend(profile);
  frontend.use(build);
  frontend.restore();
  expect(frontend).toMatchObject({ saved: undefined, current: undefined });
  expect(customFrontend(profile).saved).toBeUndefined();
});

test("a running host swaps the page it serves and keeps its address, state and token", async () => {
  const frontend = customFrontend(profile);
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
      choose: async () => {
        frontend.use(build);
        return true;
      },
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
    expect(await info()).toMatchObject({ windows: false, frontend: { saved: build, active: true } });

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
