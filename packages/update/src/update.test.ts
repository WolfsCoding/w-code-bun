import { afterAll, beforeEach, expect, test } from "bun:test";
import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createUpdater, type StagedUpdate, type UpdaterOptions } from ".";
import { releaseFile, signRelease, type Release } from "./release";
import { discardStaged, readStaged } from "./staged";

const folder = mkdtempSync(join(tmpdir(), "wcb-update-"));
const keys = () => {
  const pair = generateKeyPairSync("ed25519");
  return {
    private: pair.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    public: pair.publicKey.export({ format: "der", type: "spki" }).toString("base64"),
  };
};
const publisher = keys();
const app = { identifier: "test.app", channel: "stable", platform: "win", arch: "x64" };
const next: Release = {
  ...app,
  version: "1.1.0",
  hash: "abc",
  tarSha256: "f".repeat(64),
  tarSize: 12,
};

// What the feed serves: W Code's signed statement, and the build Electrobun would fetch.
let published: { signed: unknown; build: StagedUpdate };
const feed = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: (request) =>
    new URL(request.url).pathname === "/" + releaseFile(app) && published.signed
      ? Response.json(published.signed)
      : new Response(null, { status: 404 }),
});
afterAll(() => {
  feed.stop(true);
  rmSync(folder, { recursive: true, force: true });
});

let running = 0;
let staged: StagedUpdate | undefined;
let applied: string[] = [];
let downloads = 0;
let record = "";
/** What `apply` does. It never returns when the app quits. */
let apply: () => Promise<never>;
function publish(release: Release, key = publisher.private, build: StagedUpdate = release) {
  published = { signed: signRelease(release, key), build };
}
beforeEach(() => {
  running = downloads = 0;
  staged = undefined;
  applied = [];
  record = join(folder, crypto.randomUUID() + ".json");
  apply = () => {
    applied.push(staged!.version);
    return new Promise(() => {});
  };
  publish(next);
});
const start = (options: Partial<UpdaterOptions> = {}) =>
  createUpdater({
    installed: { ...app, version: "1.0.0" },
    feed: feed.url.origin,
    publicKey: publisher.public,
    record,
    running: () => running,
    native: {
      check: async () => published.build,
      async download() {
        downloads++;
        staged = published.build;
      },
      staged: () => staged,
      discard: () => (staged = undefined),
      apply: () => apply(),
    },
    ...options,
  });

test("concurrent checks share one request and an install cannot overtake them", async () => {
  let requests = 0;
  const response = Promise.withResolvers<Response>();
  const updater = start({
    request: () => {
      requests++;
      return response.promise;
    },
  });
  const checks = [updater.check(), updater.check()];
  expect(requests).toBe(1);
  await expect(updater.install()).rejects.toThrow("still being checked");
  response.resolve(Response.json(published.signed));
  await Promise.all(checks);
  expect(downloads).toBe(1);
  expect(updater.state().phase).toBe("ready");
});

test("stopping an automatic check aborts its request and releases the next check", async () => {
  const started = Promise.withResolvers<void>();
  const aborted = Promise.withResolvers<void>();
  let requests = 0;
  const updater = start({
    timing: { first: 1, every: 60_000 },
    request: async (_, signal) => {
      if (++requests > 1) return Response.json(published.signed);
      signal.addEventListener("abort", () => aborted.resolve(), { once: true });
      started.resolve();
      return new Promise(() => {});
    },
  });
  const stop = updater.start(() => true);
  await started.promise;
  stop();
  await aborted.promise;
  expect(updater.state().phase).toBe("idle");
  await updater.check();
  expect(updater.state().phase).toBe("ready");
  expect(requests).toBe(2);
});

test("a signed newer release is downloaded and waits for the user", async () => {
  const updater = start();
  await updater.check();
  expect(updater.state()).toMatchObject({ phase: "ready", next: "1.1.0", version: "1.0.0" });
  expect(applied).toEqual([]);
  await updater.check();
  expect(downloads).toBe(1);
  void updater.install();
  expect(applied).toEqual(["1.1.0"]);
});

test("nothing is fetched when the signature is missing, foreign or for something else", async () => {
  const signed = signRelease(next, publisher.private);
  const cases: [unknown, RegExp][] = [
    [null, /404/],
    [{}, /not signed/],
    [signRelease(next, keys().private), /not signed/],
    [{ ...signed, release: signed.release.replace("1.1.0", "1.2.0") }, /not signed/],
    [signRelease({ ...next, identifier: "other.app" }, publisher.private), /different app/],
    [signRelease({ ...next, arch: "arm64" }, publisher.private), /different app/],
  ];
  for (const [value, message] of cases) {
    published = { signed: value, build: next };
    const updater = start();
    await updater.check();
    expect(updater.state()).toMatchObject({ phase: "idle", error: expect.stringMatching(message) });
  }
  expect(downloads).toBe(0);
});

test("an older or equal signed release is no update", async () => {
  for (const version of ["0.9.0", "1.0.0"]) {
    publish({ ...next, version });
    const updater = start();
    await updater.check();
    expect(updater.state()).toMatchObject({ phase: "idle", error: undefined });
  }
  expect(downloads).toBe(0);
});

test("a build other than the signed one is refused, before and after the download", async () => {
  publish(next, publisher.private, { ...next, hash: "evil" });
  const early = start();
  await early.check();
  expect(early.state().error).toMatch(/different release/);
  expect(downloads).toBe(0);

  publish(next, publisher.private, { ...next, tarSha256: "0".repeat(64) });
  const late = start();
  await late.check();
  expect(late.state()).toMatchObject({ phase: "idle", error: expect.stringMatching(/not the signed/) });
  expect(staged).toBeUndefined();
  await expect(late.install()).rejects.toThrow("no update");
  expect(applied).toEqual([]);
});

test("a build swapped after the download is not installed, now or at the next start", async () => {
  const updater = start();
  await updater.check();
  staged = { ...next, tarSha256: "0".repeat(64) };
  await expect(updater.install()).rejects.toThrow("no update");
  await start().installAtStart();
  expect(applied).toEqual([]);
});

test("a working agent holds the install", async () => {
  const updater = start();
  await updater.check();
  running = 1;
  await expect(updater.install()).rejects.toThrow("An agent is working");
  expect(applied).toEqual([]);

  // One that starts between the request and the quit still stops it.
  running = 0;
  apply = async () => {
    running = 1;
    expect(updater.holds()).toBe(true);
    throw Error("held");
  };
  await expect(updater.install()).rejects.toThrow("held");
  expect(updater.holds()).toBe(false);
  expect(updater.state()).toMatchObject({ phase: "ready", error: "held", running: 1 });
});

test("the next start installs it once, and a failed try is not repeated", async () => {
  await start().check();
  void start().installAtStart();
  expect(applied).toEqual(["1.1.0"]);
  // The old version runs again, so the install failed.
  const after = start();
  await after.installAtStart();
  expect(applied).toEqual(["1.1.0"]);
  expect(after.state()).toMatchObject({ phase: "ready", error: expect.stringMatching(/last try/) });
  void after.install();
  expect(applied).toEqual(["1.1.0", "1.1.0"]);
  // The new version runs. Its record is gone and nothing is installed twice.
  const updated = start({ installed: { ...app, version: "1.1.0" } });
  await updated.installAtStart();
  expect(updated.state()).toMatchObject({ phase: "idle", version: "1.1.0" });
  expect(applied).toHaveLength(2);
});

test("hourly checks offer updates even when automatic downloads are off", async () => {
  const looks: boolean[] = [];
  const { promise, resolve } = Promise.withResolvers<void>();
  const manual = start({ timing: { first: 1, every: 1 } });
  const stop = manual.start(() => {
    looks.push(false);
    if (looks.length === 3) resolve();
    return false;
  });
  await promise;
  stop();
  expect(manual.state().phase).toBe("available");
  expect(downloads).toBe(0);

  const downloaded = Promise.withResolvers<void>();
  const updater = start({ timing: { first: 1, every: 60_000 } });
  const end = updater.start(() => (downloaded.resolve(), true));
  await downloaded.promise;
  await updater.check();
  end();
  expect(updater.state().phase).toBe("ready");
});

test("a staged build is read from Electrobun's record only when its recipe is unchanged", () => {
  const root = join(folder, "app");
  mkdirSync(join(root, "self-extraction"), { recursive: true });
  const recipe = join(root, "self-extraction", "abc.recipe.json");
  const text = JSON.stringify({ archive_size: 12, archive_sha256: next.tarSha256, entries: [] });
  writeFileSync(recipe, text);
  writeFileSync(
    join(root, "self-extraction", ".electrobun-prepared-update.json"),
    JSON.stringify({
      version: "1.1.0",
      hash: "abc",
      recipe_path: recipe,
      recipe_sha256: createHash("sha256").update(text).digest("hex"),
    }),
  );
  const { version, hash, tarSha256, tarSize } = next;
  expect(readStaged(root)).toEqual({ version, hash, tarSha256, tarSize });
  writeFileSync(recipe, text.replace("12", "13"));
  expect(readStaged(root)).toBeUndefined();
  writeFileSync(recipe, text);
  mkdirSync(join(root, "app.prepared-abc"));
  mkdirSync(join(root, "app"));
  discardStaged(root);
  expect(readStaged(root)).toBeUndefined();
  expect(readdirSync(root).sort()).toEqual(["app", "self-extraction"]);
  expect(readdirSync(join(root, "self-extraction"))).toEqual([]);
});

test("inspecting a release waits for explicit download and checks its signature again", async () => {
  const updater = start();
  await updater.inspect();
  expect(updater.state()).toMatchObject({ phase: "available", next: "1.1.0" });
  expect(downloads).toBe(0);
  publish(next, keys().private);
  await updater.check();
  expect(updater.state().error).toMatch(/not signed/);
  expect(downloads).toBe(0);
  publish(next);
  await updater.check();
  expect(updater.state().phase).toBe("ready");
  expect(downloads).toBe(1);
});

test("reviewing a track never applies a different native channel and policy can force Stable", async () => {
  const nightly = { ...next, channel: "canary", downloads: "https://example.test/nightly" };
  const request = async (url: string) =>
    Response.json(signRelease(url.endsWith(releaseFile(nightly)) ? nightly : next, publisher.private));
  const nightlyFeed = "https://github.com/example/releases/download/update-feed";
  const updater = start({
    nightlyFeed,
    request: async (url) => {
      expect(url).toBe(nightlyFeed + "/" + releaseFile(nightly));
      return request(url);
    },
  });
  expect(await updater.track("nightly", false)).toEqual({
    version: next.version,
    downloads: nightly.downloads,
  });
  expect(updater.state().track).toBe("stable");
  await expect(updater.track("nightly", true, "1.0.1")).rejects.toThrow("release changed");
  await updater.track("nightly", true, next.version);
  const reopened = start({ request });
  await reopened.check();
  expect(reopened.state()).toMatchObject({
    track: "nightly",
    installedTrack: "stable",
    downloads: nightly.downloads,
  });
  expect(downloads).toBe(0);
  const canary = start({ request, installed: { ...app, channel: "canary", version: "1.0.0" } });
  await canary.inspect();
  expect(canary.state()).toMatchObject({
    track: "nightly",
    installedTrack: "nightly",
    phase: "available",
  });
  const managed = start({ request, allowNightly: false });
  expect(managed.state().track).toBe("stable");
  await expect(managed.track("nightly", true, next.version)).rejects.toThrow("disabled by policy");
  await reopened.track("stable", true, next.version);
  await reopened.check();
  expect(downloads).toBe(1);
});

test("a missing or unsigned installer cannot change the update track", async () => {
  const updater = start({ request: async () => Response.json(published.signed) });
  publish({ ...next, channel: "canary" });
  await expect(updater.track("nightly", true, next.version)).rejects.toThrow("installer");
  publish({ ...next, channel: "canary", downloads: "https://example.test" }, keys().private);
  await expect(updater.track("nightly", true, next.version)).rejects.toThrow("not signed");
  expect(updater.state().track).toBe("stable");
});
