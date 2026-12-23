import { afterEach, beforeEach, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promptLinks } from "./promptLinks";

let profile: string;
beforeEach(async () => {
  profile = await mkdtemp(join(tmpdir(), "wcb-links-"));
});
afterEach(() => rm(profile, { recursive: true, force: true }));

const forwarder = resolve(import.meta.dir, "../../apps/account/callback.js");
const forward = (...args: string[]) =>
  Bun.spawn([process.execPath, forwarder, join(profile, "connect-callback"), ...args]).exited;

test("a prompt link reaches a running app, and one that comes earlier waits for it", async () => {
  const early = "w-code://new?prompt=Early";
  await forward(early);
  const next = Promise.withResolvers<void>();
  const links = promptLinks(profile, () => next.resolve());
  try {
    expect(links.take()).toEqual([early]);
    expect(links.take()).toEqual([]);
    const late = "w-code://new/?prompt=" + encodeURIComponent('Späť & "100%"\nx');
    await forward(late);
    await next.promise;
    expect(links.take()).toEqual([late]);
    expect(readdirSync(join(profile, "links"))).toEqual([]);
  } finally {
    links.close();
  }
});

test("the forwarder drops everything that is not a prompt link", async () => {
  await Promise.all([
    forward("w-code://open?prompt=Hi"),
    forward("w-code://new.evil?prompt=Hi"),
    forward("https://example.test/?w-code://new?prompt=Hi"),
    forward("w-code://new?prompt=Hi", "--eval"),
    forward('w-code://new?prompt=Hi" --eval "x'),
    forward(),
  ]);
  expect(readdirSync(profile)).toEqual([]);
});
