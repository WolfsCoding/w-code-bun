import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { firefoxFixture } from "../../scripts/fixtures/firefox";
import { parseProfiles, signInCookies, signInProfiles, signInSites, siteName } from "./signIns";

let root: string;
let profile: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "wcb-firefox-"));
  profile = await firefoxFixture(root);
  process.env.WCB_FIREFOX_PROFILES = root;
});
afterAll(async () => {
  delete process.env.WCB_FIREFOX_PROFILES;
  await rm(root, { recursive: true, force: true });
});

test("only the cookies of chosen sites are read, and the profile stays as it was", async () => {
  const file = Bun.file(join(profile, "cookies.sqlite"));
  const before = await file.bytes();
  expect(signInProfiles()).toEqual([{ id: profile, name: "Firefox · default" }]);
  expect(signInSites(profile)).toEqual([
    { site: "127.0.0.1", cookies: 1 },
    { site: "bank.example", cookies: 1 },
    { site: "example.co.uk", cookies: 2 },
  ]);
  const [a, b, ...others] = signInCookies(profile, ["example.co.uk"]);
  expect(others).toEqual([]);
  expect(a).toMatchObject({ domain: ".accounts.example.co.uk", secure: true, sameSite: "None" });
  expect(a.expires! * 1000 - Date.now()).toBeLessThan(86400_001);
  expect(b).toMatchObject({ url: "https://example.co.uk/", httpOnly: false, sameSite: "Strict" });
  expect(b).not.toHaveProperty("domain");
  expect(await file.bytes()).toEqual(before);
  expect(await readdir(profile)).toEqual(["cookies.sqlite"]);
});

test("a folder that is no listed profile, or one still in use, is not read", async () => {
  expect(() => signInSites(join(profile, ".."))).toThrow("not there");
  const log = join(profile, "cookies.sqlite-wal");
  await Bun.write(log, "unfinished");
  expect(() => signInSites(profile)).toThrow("Close the other browser");
  await rm(log);
});

test("a profiles.ini cannot point a relative path out of its folder", () => {
  const ini = "[Profile0]\r\nName=Me\r\nIsRelative=1\r\nPath=../../elsewhere\r\n[General]\r\nPath=x\r\n";
  expect(parseProfiles(ini, root)).toEqual([]);
  expect(parseProfiles("[Profile0]\r\nIsRelative=1\r\nPath=Profiles/me\r\n", root)).toEqual([
    { name: "me", folder: join(root, "Profiles/me") },
  ]);
});

test("hosts are grouped by site", () => {
  const cases = {
    ".accounts.google.com": "google.com",
    "www.bbc.co.uk": "bbc.co.uk",
    localhost: "localhost",
    "192.168.0.1": "192.168.0.1",
    "app.linear.app": "linear.app",
    "gist.github.io": "github.io",
    "t.co": "t.co",
  };
  for (const [host, site] of Object.entries(cases)) expect([host, siteName(host)]).toEqual([host, site]);
});
