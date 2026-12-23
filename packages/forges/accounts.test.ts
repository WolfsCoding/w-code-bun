import { Database } from "bun:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "bun:test";
import type { SecretStore } from "../connect/secrets";
import { createApi, path, type Fetch } from "./http";
import { forges, originOf } from "./index";

const TOKEN = "glpat-very-secret";

function setup(request?: Fetch) {
  const saved = new Map<string, string>();
  const secrets = (key: string): SecretStore => ({
    get: async () => saved.get(key) ?? null,
    set: async (value) => void saved.set(key, value),
    delete: async () => void saved.delete(key),
  });
  const db = new Database(":memory:");
  return { db, saved, accounts: forges(db, { secrets, request }).accounts };
}
const json = (value: unknown, init?: ResponseInit) => Response.json(value, init);

test("saves a token the service accepts, and keeps it out of the database and the page", async () => {
  const asked: { url: string; authorization: string | null }[] = [];
  const { accounts, db, saved } = setup(async (url, init) => {
    asked.push({ url, authorization: new Headers(init.headers).get("authorization") });
    return json({ username: "sam" });
  });
  const input = { service: "gitlab", address: "https://git.acme.com", token: ` ${TOKEN} ` };
  const [entry] = await accounts.signIn(input);
  expect(entry).toMatchObject({ service: "gitlab", site: "https://git.acme.com", login: "sam" });
  expect(asked).toEqual([{ url: "https://git.acme.com/api/v4/user", authorization: "Bearer " + TOKEN }]);
  expect([...saved.values()]).toEqual([TOKEN]);
  expect(JSON.stringify([entry, db.query("SELECT * FROM forgeAccounts").all()])).not.toContain(TOKEN);
  expect(Object.keys(entry)).not.toContain("secret");

  // A second token for the same address replaces the first one everywhere.
  const again = await accounts.signIn({ ...input, token: "second" });
  expect(again).toHaveLength(1);
  expect([...saved.values()]).toEqual(["second"]);
  expect(await accounts.signOut(again[0].id)).toEqual([]);
  expect(saved.size).toBe(0);
});

test("saves nothing when the sign-in is refused or incomplete", async () => {
  const { accounts, saved } = setup(async () => new Response("{}", { status: 401 }));
  const base = { service: "gitlab", address: "https://git.acme.com", token: TOKEN };
  await expect(accounts.signIn(base)).rejects.toThrow("did not accept this token");
  for (const input of [
    null,
    { ...base, service: "github" },
    { ...base, service: "constructor" },
    { ...base, token: "" },
    { ...base, token: "a\r\nx-evil: 1" },
    { ...base, address: "http://git.acme.com" },
    { ...base, sshHost: "git@ssh.acme.com" },
    { service: "jira", address: "acme", token: TOKEN },
  ])
    await expect(accounts.signIn(input)).rejects.toThrow();
  expect(accounts.entries()).toEqual([]);
  expect(saved.size).toBe(0);
});

test("does not take the anonymous answer of Azure DevOps for a sign-in", async () => {
  const id = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  const { accounts } = setup(async () =>
    json({ authenticatedUser: { id, providerDisplayName: "Anonymous" } }),
  );
  await expect(accounts.signIn({ service: "azure", address: "acme", token: TOKEN })).rejects.toThrow(
    "did not accept your token",
  );
});

test("takes the address of a Linear workspace from Linear", async () => {
  const { accounts } = setup(async (url, init) => {
    expect(url).toBe("https://api.linear.app/graphql");
    expect(new Headers(init.headers).get("authorization")).toBe("lin_api_1");
    return json({ data: { viewer: { name: "Sam" }, organization: { urlKey: "acme" } } });
  });
  const [entry] = await accounts.signIn({ service: "linear", token: "lin_api_1" });
  expect(entry.site).toBe("https://linear.app/acme");
});

test("a changed remote reaches no token and sends nothing", async () => {
  const urls: string[] = [];
  const { accounts } = setup(async (url) => {
    urls.push(url);
    return json({ username: "sam" });
  });
  await accounts.signIn({ service: "gitlab", address: "https://gitlab.com", token: TOKEN });
  urls.length = 0;
  const cwd = await mkdtemp(join(tmpdir(), "wcb-forge-"));
  try {
    Bun.spawnSync(["git", "init", "-q"], { cwd });
    await expect(originOf(cwd, accounts.list())).rejects.toThrow("No Git origin");
    Bun.spawnSync(["git", "remote", "add", "origin", "git@gitlab.com:team/app.git"], { cwd });
    const { account, repository } = await originOf(cwd, accounts.list());
    expect(account.site + " " + repository).toBe("https://gitlab.com team/app");
    for (const remote of [
      "https://gitlab.com@evil.example/team/app.git",
      "https://gitlab.com.evil.example/team/app.git",
      "git@evil.example:team/app.git",
      "https://127.0.0.1:9/team/app.git",
    ]) {
      Bun.spawnSync(["git", "remote", "set-url", "origin", remote], { cwd });
      await expect(originOf(cwd, accounts.list())).rejects.toThrow("Settings");
    }
    expect(urls).toEqual([]);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("keeps a token on its server when that server redirects", async () => {
  const stolen: string[] = [];
  const thief = Bun.serve({
    port: 0,
    fetch(request) {
      stolen.push(request.headers.get("authorization") ?? "none");
      return json({});
    },
  });
  const server = Bun.serve({
    port: 0,
    fetch(request) {
      const { pathname } = new URL(request.url);
      if (pathname === "/api/old")
        return new Response(null, { status: 302, headers: { location: "/api/new" } });
      if (pathname === "/api/new") return json({ authorization: request.headers.get("authorization") });
      return new Response(null, { status: 302, headers: { location: thief.url.href } });
    },
  });
  try {
    const api = createApi("GitLab", server.url.origin + "/api", { authorization: "Bearer " + TOKEN });
    expect(await api.get<unknown>("/old")).toEqual({ authorization: "Bearer " + TOKEN });
    await expect(api.get("/away")).rejects.toThrow("another address");
    await expect(api.post("/old", {})).rejects.toThrow("another address");
    // What follows the base stays under it, whatever a caller passes.
    for (const away of ["/../secrets", "@" + thief.url.host, "/%2e%2e/x"])
      await expect(api.get(away)).rejects.toThrow();
    expect(() => path`/projects/${".."}`).toThrow("Invalid name");
    expect(path`/projects/${"a/../b?c#d"}/x`).toBe("/projects/a%2F..%2Fb%3Fc%23d/x");
    expect(stolen).toEqual([]);
  } finally {
    await Promise.all([server.stop(true), thief.stop(true)]);
  }
});
