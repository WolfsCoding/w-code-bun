import { afterAll, expect, test } from "bun:test";
import { issueMethods } from "../issues";
import { defaultFilters } from "../issues/types";
import { connected, removeCheckouts } from "./fixtures/checkout";
import { fakeGitlab } from "./fixtures/gitlab";

afterAll(removeCheckouts);

type Connected = Awaited<ReturnType<typeof connected>>;
/** The calls the Issues page makes, in a checkout that has no GitHub sign-in to fall back to. */
const page = ({ root, store }: Connected) =>
  issueMethods({
    async provider(scope) {
      const found = await store.issues(root, scope);
      if (!found) throw Error("This would go to GitHub.");
      return found;
    },
    sources: () => store.sources(),
  });

const host = "git.acme.com";
const repository = "team/web/orbit";
const scope = { host, repository };
const gitlab = () =>
  connected(
    "git@git.acme.com:team/web/orbit.git",
    { service: "gitlab", address: "https://git.acme.com", token: "glpat-1" },
    { "https://git.acme.com": { authorization: "Bearer glpat-1", answer: fakeGitlab(repository) } },
  );

test("lists, reads and creates GitLab issues", async () => {
  const issues = page(await gitlab());
  const list = await issues.issueList(defaultFilters);
  expect(list).toMatchObject({ service: "GitLab", creates: true, ...scope, next: null });
  expect(list.rows).toHaveLength(2);
  expect(list.rows[0]).toMatchObject({
    ...scope,
    number: 12,
    state: "OPEN",
    url: "https://git.acme.com/team/web/orbit/-/issues/12",
    labels: [{ name: "bug", color: "D9534F" }],
    assignees: ["sam"],
  });
  const numbers = async (filters: object) =>
    (await issues.issueList({ ...defaultFilters, ...filters }, null, scope)).rows.map(
      (row) => row.number,
    );
  expect(await numbers({ status: "closed" })).toEqual([4]);
  expect(await numbers({ who: "assigned" })).toEqual([12]);
  expect(await numbers({ labels: ["docs"] })).toEqual([9]);
  expect(await numbers({ q: "syntax" })).toEqual([9]);
  await expect(numbers({ who: "mentioned" })).rejects.toThrow("mention");

  const detail = await issues.issueDetail({ ...scope, number: 12 });
  expect(detail).toMatchObject({
    service: "GitLab",
    writable: false,
    comments: [{ author: "maya", body: "I can reproduce this with the keyboard alone." }],
    events: [{ actor: "maya", text: "added bug label" }],
    reactions: [{ content: "THUMBS_UP", count: 2 }],
    pulls: [{ host, repository, number: 41 }],
  });
  await expect(issues.issueDetail({ ...scope, number: 99 })).rejects.toThrow("not found");
  expect((await issues.issueOptions(scope)).assignees).toEqual(["kai", "maya", "sam"]);

  expect(
    await issues.createIssue(scope, { title: " Add a shortcut ", body: "For search.", labels: ["docs"] }),
  ).toEqual({
    ...scope,
    number: 13,
    title: "Add a shortcut",
    url: "https://git.acme.com/team/web/orbit/-/issues/13",
  });
  expect((await issues.issueList(defaultFilters)).rows).toContainEqual(
    expect.objectContaining({ number: 13, labels: [{ name: "docs", color: "5CB85C" }] }),
  );
});

test("issues of another server or repository send nothing", async () => {
  const site = await gitlab();
  const issues = page(site);
  for (const other of [
    { repository },
    { repository: "team/other", host },
    { repository, host: "evil.example" },
    { repository: "ENG", host: "linear.app/acme" },
  ]) {
    await expect(issues.issueDetail({ ...other, number: 12 })).rejects.toThrow("another repository");
    await expect(issues.createIssue(other, { title: "x", body: "", labels: [] })).rejects.toThrow(
      "another repository",
    );
  }
  await expect(issues.createIssue(scope, { title: "  ", body: "", labels: [] })).rejects.toThrow(
    "title",
  );
  Bun.spawnSync(["git", "remote", "set-url", "origin", "https://evil.example/team/web/orbit.git"], {
    cwd: site.root,
  });
  await expect(issues.issueList(defaultFilters)).rejects.toThrow("evil.example");
  await expect(issues.issueDetail({ ...scope, number: 12 })).rejects.toThrow("Sign in to git.acme.com");
  expect(site.sent).toEqual([]);
});
