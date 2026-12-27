import { serverAccount } from "./discovery";
import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { memoryStore } from "./fixtures";
import { createApi, path, type Fetch } from "./http";
import { forges, resolveRemote } from ".";

const TOKEN = "glpat-very-secret";

function setup(request?: Fetch) {
  const { saved, secrets } = memoryStore();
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

test("Bitbucket Data Center binds the server path and its alternate SSH host", async () => {
  const { accounts } = setup(async (url, init) => {
    expect(url).toBe("https://code.example/bitbucket/rest/api/latest/projects?limit=1");
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer " + TOKEN);
    return json({ values: [] }, { headers: { "X-AUSERNAME": "sam" } });
  });
  await accounts.signIn({
    service: "bitbucketdc",
    address: "https://code.example/bitbucket",
    sshHost: "ssh.example",
    token: TOKEN,
  });
  for (const url of [
    "https://code.example/bitbucket/scm/TEAM/demo.git",
    "ssh://git@ssh.example:7999/TEAM/demo.git",
  ])
    expect(resolveRemote(url, accounts.list())).toMatchObject({
      account: { login: "sam" },
      repository: "TEAM/demo",
    });
  expect(() => resolveRemote("https://code.example/other/scm/TEAM/demo.git", accounts.list())).toThrow();
});

test("discovery confines environment tokens to their named service and keeps them off the page", async () => {
  const request: Fetch = async (url, init) => {
    expect(url).toBe("https://source.tanstack.com/api/v1/user");
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer " + TOKEN);
    return json({ username: "sam" });
  };
  const missing = async () => "";
  const found = await serverAccount("tanstack", request, { SRC_TOKEN: TOKEN }, missing);
  expect(found?.account).toMatchObject({ source: "SRC_TOKEN", login: "sam" });
  expect(JSON.stringify(found?.account)).not.toContain(TOKEN);
  expect(
    await serverAccount(
      "tanstack",
      request,
      { SRC_HOST: "elsewhere.example", SRC_TOKEN: TOKEN },
      missing,
    ),
  ).toBeUndefined();
  expect(await serverAccount("gitlab", request, {}, async () => TOKEN)).toBeUndefined();
});

test("two logins on one Linear workspace bind independently, including after one signs out", async () => {
  const { secrets } = memoryStore();
  const db = new Database(":memory:");
  const service = forges(db, {
    secrets,
    request: async (_, init) => {
      const id = new Headers(init.headers).get("authorization");
      const query = JSON.parse(String(init.body)).query;
      if (query.includes("organization"))
        return json({
          data: { viewer: { id, name: "Same display name" }, organization: { urlKey: "org" } },
        });
      return json({
        data: {
          teams: { nodes: [{ name: "Engineering", key: "ENG" }], pageInfo: { hasNextPage: false } },
        },
      });
    },
  });
  await service.accounts.signIn({ service: "linear", token: "first" });
  const [first, second] = await service.accounts.signIn({ service: "linear", token: "second" });
  expect(second.trackerAccount).toBe(second.id);
  const [one] = await service.sourcesFor(first.id);
  const [two] = await service.sourcesFor(second.id);
  expect(one.account).toBeUndefined();
  expect(two.account).toBe(second.id);
  expect((await service.issues("", two))?.scope.account).toBe(second.id);
  await service.accounts.signOut(second.id);
  await expect(service.issues("", two)).rejects.toThrow("Reconnect");
  expect((await service.issues("", one))?.scope.repository).toBe("ENG");
  db.close();
});
