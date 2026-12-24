import { afterAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startHost } from "../index";
import { fixture } from "../../../scripts/fixtures/fixture";
import type { Info, Methods } from "../../protocol";

const folder = await realpath(await mkdtemp(join(tmpdir(), "wcb-setup-")));
const hosts: ReturnType<typeof startHost>[] = [];
afterAll(async () => {
  await Promise.all(hosts.map((host) => host.close()));
  await rm(folder, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
});
await Bun.write(join(folder, "web/index.html"), "");

function open(database: string, options: { root?: string; frontend?: string } = {}) {
  const host = startHost({ database, assets: join(folder, "web"), run: async () => {}, ...options });
  hosts.push(host);
  return {
    close: host.close,
    async call<M extends "init" | "finishSetup" | "removeProject">(name: M, ...args: unknown[]) {
      const response = await fetch(host.origin + "/api/" + name, {
        method: "POST",
        headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
        body: JSON.stringify(args),
      });
      return (await response.json()) as ReturnType<Methods[M]>;
    },
  };
}
const offered = async (host: ReturnType<typeof open>) => ((await host.call("init")) as Info).setup;

test("a new profile is offered setup until it is finished", async () => {
  const database = join(folder, "new.sqlite");
  const first = open(database);
  expect(await offered(first)).toBe(true);
  await first.close();
  const second = open(database);
  expect(await offered(second)).toBe(true);
  await second.call("finishSetup");
  expect(await offered(second)).toBe(false);
  await second.close();
  expect(await offered(open(database))).toBe(false);
});

test("a profile from an earlier build is never offered setup, even without projects", async () => {
  const { database } = await fixture();
  expect(await offered(open(database))).toBe(false);
});

test("starting on a folder counts as set up, also once that project is gone", async () => {
  const root = join(folder, "orbit");
  await mkdir(root);
  const host = open(join(folder, "folder.sqlite"), { root });
  expect(await offered(host)).toBe(false);
  await host.call("removeProject", root);
  expect(await offered(host)).toBe(false);
});

test("a custom frontend is not offered setup", async () => {
  expect(await offered(open(join(folder, "custom.sqlite"), { frontend: "mine" }))).toBe(false);
});
