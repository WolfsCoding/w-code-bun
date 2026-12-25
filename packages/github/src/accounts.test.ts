import { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { forges } from "@w-code/forges";
import { githubIssues } from "@w-code/issues/github";
import { defaultFilters } from "@w-code/issues/types";
import { githubPulls } from "@w-code/pulls";
import { defaults, pullReference } from "@w-code/pulls/model";
import { githubChoices, githubHosts, onGitHub } from "./accounts";
import { fakeGh } from "./fixtures/gh";
import { github } from ".";

const loose = ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN", "GH_HOST"];
const before = loose.map((name) => [name, process.env[name]] as const);
const row = {
  number: 7,
  title: "Trim input",
  repository: { nameWithOwner: "team/orbit" },
  state: "OPEN",
  isDraft: false,
  author: { login: "sam" },
  updatedAt: "2026-12-01T10:00:00Z",
  url: "https://github.acme.com/team/orbit/issues/7",
  labels: { nodes: [] },
  assignees: { nodes: [] },
  comments: { totalCount: 0 },
  reviewRequests: { nodes: [] },
  commits: { nodes: [] },
};
const answer = {
  data: {
    repository: { hasIssuesEnabled: true },
    search: { issueCount: 1, nodes: [row], pageInfo: { hasNextPage: false, endCursor: null } },
  },
};

let folder: string;
let gh: Awaited<ReturnType<typeof fakeGh>>;
let db: Database;
let choices: ReturnType<typeof githubChoices>;
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), "wcb-gh-"));
  gh = await fakeGh(
    join(folder, "bin"),
    { "github.com": ["sam", "sam-work"], "github.acme.com": ["sboehm"], "acme.ghe.com": ["a", "b"] },
    () => ({ stdout: JSON.stringify(answer) }),
  );
  Bun.spawnSync(["git", "init", "-q"], { cwd: folder });
});
beforeEach(() => {
  for (const name of loose) delete process.env[name];
  gh.calls.length = 0;
  db = new Database(":memory:");
  choices = githubChoices(db);
});
afterEach(() => {
  for (const [name, value] of before)
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
});
afterAll(async () => {
  githubChoices(new Database(":memory:"));
  await gh.close();
  await rm(folder, { recursive: true, force: true });
});
async function at(origin: string) {
  Bun.spawnSync(["git", "remote", "remove", "origin"], { cwd: folder });
  Bun.spawnSync(["git", "remote", "add", "origin", origin], { cwd: folder });
  return folder;
}
const used = () => gh.calls.map(({ host, token }) => [host, token]);

test("the account picked for a server is used there, saved, and given back to gh with null", async () => {
  const client = await github(await at("https://github.com/team/orbit.git"));
  await client.get("");
  const [hub] = await choices.choose("github.com", "sam-work");
  expect(hub).toEqual({
    host: "github.com",
    accounts: ["sam", "sam-work"],
    active: "sam",
    chosen: "sam-work",
  });
  await client.get("");
  githubChoices(new Database(":memory:"));
  await client.get("");
  choices = githubChoices(db);
  await client.get("");
  await choices.choose("github.com", null);
  await client.get("");
  const [own, work] = ["sam@github.com", "sam-work@github.com"];
  expect(used().map(([, token]) => token)).toEqual([own, work, own, work, own]);
  await expect(choices.choose("github.com", "eve")).rejects.toThrow("not signed in");
  await expect(choices.choose("evil.example", null)).rejects.toThrow("not signed in");
});

test("an account that signed out is named instead of using another one", async () => {
  await choices.choose("acme.ghe.com", "b");
  const client = await github(await at("https://acme.ghe.com/team/orbit"));
  await client.get("");
  expect(used()).toEqual([["acme.ghe.com", "b@acme.ghe.com"]]);
  gh.hosts["acme.ghe.com"] = ["a"];
  choices = githubChoices(db);
  try {
    await choices.choose("github.com", null);
    await expect(client.get("")).rejects.toThrow("no longer signed in to acme.ghe.com as b");
    expect((await githubHosts()).find(({ host }) => host === "acme.ghe.com")?.chosen).toBe("b");
    expect(used()).toHaveLength(1);
  } finally {
    gh.hosts["acme.ghe.com"] = ["a", "b"];
  }
});

test("pull requests and issues of an Enterprise server come from it and name it", async () => {
  const root = await at("git@github.acme.com:team/orbit.git");
  const { pulls, issues } = forges(new Database(":memory:"), {
    secrets: undefined as never,
    origin: async () => undefined,
  });
  expect(await pulls(root)).toBeUndefined();
  expect(await issues(root)).toBeUndefined();
  const provider = await githubPulls(root);
  const scope = { host: "github.acme.com", repository: "team/orbit" };
  expect(provider.scope).toEqual(scope);
  const page = await provider.list(defaults, null);
  expect(page).toMatchObject(scope);
  expect(page.rows[0]).toMatchObject({
    ...scope,
    url: "https://github.acme.com/team/orbit/pull/7",
  });
  await expect(provider.detail({ repository: "team/orbit", number: 7 })).rejects.toThrow(
    "different repository",
  );
  const list = await githubIssues(await github(root)).list(defaultFilters, null);
  expect(list).toMatchObject({ ...scope, rows: [scope] });
  expect(new Set(used().map(String))).toEqual(new Set(["github.acme.com,sboehm@github.acme.com"]));
});

test("a Git remote cannot get a token that was not meant for its server", async () => {
  for (const name of loose.slice(0, 4)) process.env[name] = "loose";
  const root = await at("https://evil.example/team/orbit.git");
  expect(await onGitHub("evil.example")).toBe(false);
  await expect(github(root)).rejects.toThrow("GitHub Enterprise server that gh is signed in to");
  await (await github(await at("https://github.acme.com/team/orbit"))).get("");
  expect(used()).toEqual([["github.acme.com", "sboehm@github.acme.com"]]);
  for (const path of ["team/orbit?x=1", "a/b/c", "team/or%26bit", "-x/orbit"])
    await expect(github(await at("git@github.acme.com:" + path))).rejects.toThrow("Enterprise");
});

test("the variables of gh count for the server that GH_HOST names", async () => {
  process.env.GH_ENTERPRISE_TOKEN = "ci";
  process.env.GH_HOST = "ci.acme.com";
  await (await github(await at("https://ci.acme.com/team/orbit"))).get("");
  expect(used()).toEqual([["ci.acme.com", "ci"]]);
});

test("links of Enterprise servers are read, and those of unknown servers only while shown", () => {
  const pull = (host: string) => `https://${host}/team/orbit/pull/7/files`;
  const ref = (host: string) => ({ host, repository: "team/orbit", number: 7 });
  for (const host of ["github.acme.com", "acme.ghe.com"])
    expect(pullReference(pull(host))).toEqual(ref(host));
  const shown = { host: "code.acme.com", repository: "team/web" };
  expect(pullReference(pull(shown.host))).toBeNull();
  expect(pullReference(pull(shown.host), shown)).toEqual(ref(shown.host));
});
