import { afterAll, expect, test } from "bun:test";
import { issueMethods } from "../issues";
import { defaultFilters } from "../issues/types";
import { adfToMarkdown, markdownToAdf } from "./adf";
import { htmlToMarkdown } from "./html";
import { connected, removeCheckouts } from "./fixtures/checkout";
import { basic } from "./fixtures";
import { fakeAzure } from "./fixtures/azure";
import { fakeForgejo } from "./fixtures/forgejo";
import { fakeGitcafe } from "./fixtures/gitcafe";
import { fakeGitlab } from "./fixtures/gitlab";
import { fakeJira } from "./fixtures/jira";
import { fakeLinear } from "./fixtures/linear";
import { fakeTanstack } from "./fixtures/tanstack";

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
    await issues.createIssue(scope, {
      title: " Add a shortcut ",
      body: "For search.",
      labels: ["docs"],
    }),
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

const trackers = async () => {
  const site = await connected(
    "https://github.com/acme/orbit.git",
    { service: "linear", token: "lin-1" },
    {
      "https://api.linear.app": { authorization: "lin-1", answer: fakeLinear() },
      "https://shop.atlassian.net": { authorization: basic("sam@acme.com", "j-1"), answer: fakeJira() },
    },
  );
  await site.store.accounts.signIn({
    service: "jira",
    address: "shop",
    email: "sam@acme.com",
    token: "j-1",
  });
  site.sent.length = 0;
  return site;
};

test("offers the teams and projects of every tracker that answers", async () => {
  const { store } = await trackers();
  expect(await store.sources()).toEqual([
    { service: "Linear", host: "linear.app/acme", repository: "ENG", name: "Engineering" },
    { service: "Linear", host: "linear.app/acme", repository: "DES", name: "Design" },
    { service: "Jira", host: "shop.atlassian.net", repository: "SHOP", name: "Web shop" },
  ]);
});

test("lists, reads and creates Linear issues", async () => {
  const site = await trackers();
  const issues = page(site);
  const eng = { host: "linear.app/acme", repository: "ENG" };
  const list = async (filters: object) =>
    (await issues.issueList({ ...defaultFilters, ...filters }, null, eng)).rows;
  expect((await list({}))[0]).toMatchObject({
    ...eng,
    number: 24,
    key: "ENG-24",
    url: "https://linear.app/acme/issue/ENG-24",
    labels: [{ name: "Bug", color: "EB5757" }],
  });
  const numbers = async (filters: object) => (await list(filters)).map((row) => row.number);
  expect(await numbers({})).toEqual([24, 21]);
  expect(await numbers({ status: "closed" })).toEqual([17]);
  expect(await numbers({ who: "assigned", labels: ["Bug"] })).toEqual([24]);
  expect(await numbers({ q: "eng-21" })).toEqual([21]);
  expect(await numbers({ q: "OPS-21" })).toEqual([]);

  const detail = await issues.issueDetail({ ...eng, number: 24 });
  expect(detail).toMatchObject({
    key: "ENG-24",
    older: "older",
    pulls: [{ repository: "acme/orbit", number: 7, title: "Trim the query" }],
    reactions: [
      { content: "THUMBS_UP", count: 2 },
      { content: "HOORAY", count: 1 },
    ],
  });
  expect(detail.events.map(({ text }) => text)).toEqual(["moved to In Progress", "added Bug"]);
  expect(detail.comments.map(({ id }) => id)).toEqual(["c1", "c2"]);
  const older = await issues.issueComments({ ...eng, number: 24 }, "older");
  expect(older).toMatchObject({ older: null, comments: [{ id: "c0" }] });
  await expect(issues.issueDetail({ ...eng, number: 99 })).rejects.toThrow("not found");

  expect(
    await issues.createIssue(eng, { title: "Add a shortcut", body: "", labels: ["Feature"] }),
  ).toMatchObject({ ...eng, number: 25, key: "ENG-25" });
  expect((await list({}))[0]).toMatchObject({ number: 25, labels: [{ name: "Feature" }] });
  await expect(issues.createIssue(eng, { title: "x", body: "", labels: ["Unknown"] })).rejects.toThrow(
    "no label",
  );
  expect(new Set(site.sent.map((item) => item.origin))).toEqual(new Set(["https://api.linear.app"]));
});

test("lists, reads and creates Jira issues", async () => {
  const site = await trackers();
  const issues = page(site);
  const shop = { host: "shop.atlassian.net", repository: "SHOP" };
  const list = async (filters: object) =>
    (await issues.issueList({ ...defaultFilters, ...filters }, null, shop)).rows;
  const numbers = async (filters: object) => (await list(filters)).map((row) => row.number);
  expect((await list({}))[0]).toMatchObject({
    ...shop,
    key: "SHOP-31",
    url: "https://shop.atlassian.net/browse/SHOP-31",
    author: "Kai Lindt",
  });
  expect(await numbers({ status: "closed" })).toEqual([22]);
  expect(await numbers({ who: "assigned", labels: ["checkout"] })).toEqual([31]);
  expect(await numbers({ assignee: "Kai Lindt" })).toEqual([]);
  expect(await numbers({ q: "28" })).toEqual([28]);
  // Jira refuses a search for an issue that does not exist, so it is repeated as text.
  expect(await numbers({ q: "SHOP-404" })).toEqual([]);

  const detail = await issues.issueDetail({ ...shop, number: 31 });
  expect(detail).toMatchObject({
    body: "The total is **wrong** with two coupons.\n\n- Add both coupons",
    commentCount: 3,
    older: "2",
    comments: [{ body: "Seen on mobile too." }, { body: "The tax line is right." }],
  });
  expect(detail.events.map(({ text }) => text)).toEqual(["moved to To Do", "added checkout"]);
  expect(await issues.issueComments({ ...shop, number: 31 }, "2")).toMatchObject({
    older: null,
    comments: [{ body: "Reported by a customer." }],
  });
  await expect(issues.issueDetail({ ...shop, number: 99 })).rejects.toThrow("not found");
  expect(
    await issues.createIssue(shop, { title: "Round up", body: "Use **cents**.", labels: ["mobile"] }),
  ).toMatchObject({ ...shop, number: 32, key: "SHOP-32" });
  expect((await issues.issueDetail({ ...shop, number: 32 })).body).toBe("Use **cents**.");
  await expect(
    issues.issueList(defaultFilters, null, { ...shop, repository: "A OR 1" }),
  ).rejects.toThrow("Invalid");
  expect(new Set(site.sent.map((item) => item.origin))).toEqual(new Set(["https://shop.atlassian.net"]));
});

test("turns Markdown into a Jira document and back", () => {
  const markdown = [
    "# Crash on launch",
    "Opens **then** *dies* with `EPIPE`, see [the log](<https://logs.test/1>).",
    "- first\n- second\n\n  1. nested",
    "```ts\nconst a = 1;\n```",
    "> quoted",
    "---",
    String.raw`Typed \*stars\*, \_under\_ but snake_case, \[box\] and \\`,
    "\\# heading\n\\- list",
    "Run ``a ` b`` once.",
  ].join("\n\n");
  expect(adfToMarkdown(markdownToAdf(markdown))).toBe(markdown);
  expect(adfToMarkdown(null)).toBe("");
  // Jira refuses a document with a rule in a quote or a link to nowhere.
  const nested = JSON.stringify(markdownToAdf("> # a\n> ---\n> [b](javascript:alert) <i>c</i>"));
  expect(nested).not.toContain("rule");
  expect(nested).not.toContain("heading");
  expect(nested).not.toContain("javascript");
  expect(
    adfToMarkdown({
      type: "doc",
      content: [
        {
          type: "table",
          content: [
            {
              type: "tableRow",
              content: ["a", "b|c"].map((text) => ({
                type: "tableHeader",
                content: [{ type: "paragraph", content: [{ type: "text", text }] }],
              })),
            },
          ],
        },
        { type: "mediaSingle", content: [] },
      ],
    }),
  ).toBe("| a | b\\|c |\n| --- | --- |\n\n_(attachment, open in Jira to view)_");
});

test("lists, reads and creates Forgejo issues", async () => {
  const scope = { host: "code.acme.com", repository: "team/orbit" };
  const issues = page(
    await connected(
      "https://code.acme.com/team/orbit.git",
      { service: "forgejo", address: "https://code.acme.com", token: "f-1" },
      {
        "https://code.acme.com": { authorization: "token f-1", answer: fakeForgejo(scope.repository) },
      },
    ),
  );
  const list = await issues.issueList(defaultFilters);
  expect(list).toMatchObject({ service: "Forgejo", creates: true, ...scope, next: null });
  expect(list.rows).toMatchObject([{ number: 12, assignees: ["sam"] }, { number: 9 }]);
  const numbers = async (filters: object) =>
    (await issues.issueList({ ...defaultFilters, ...filters }, null, scope)).rows.map(
      (row) => row.number,
    );
  expect(await numbers({ status: "closed" })).toEqual([4]);
  expect(await numbers({ who: "assigned" })).toEqual([12]);
  expect(await numbers({ labels: ["docs"] })).toEqual([9]);
  expect(await numbers({ labels: ["docs", "bug"] })).toEqual([]);

  expect(await issues.issueDetail({ ...scope, number: 12 })).toMatchObject({
    comments: [{ author: "maya", body: "I can reproduce this with the keyboard alone." }],
    events: [{ actor: "maya", text: "added bug" }],
    reactions: [
      { content: "THUMBS_UP", count: 2 },
      { content: "HEART", count: 1 },
    ],
    pulls: [{ ...scope, number: 41 }],
  });
  // Pull request 41 answers under the same address as an issue.
  for (const number of [41, 99])
    await expect(issues.issueDetail({ ...scope, number })).rejects.toThrow("not found");
  expect((await issues.issueOptions(scope)).assignees).toEqual(["kai", "maya", "sam"]);
  expect(
    await issues.createIssue(scope, { title: "Add a shortcut", body: "", labels: ["docs"] }),
  ).toMatchObject({ number: 13, url: "https://code.acme.com/team/orbit/issues/13" });
  expect(await numbers({ labels: ["docs"] })).toEqual([13, 9]);
  await expect(
    issues.createIssue(scope, { title: "Add a shortcut", body: "", labels: ["gone"] }),
  ).rejects.toThrow('no label "gone"');
});

test("lists, reads and creates Azure DevOps work items", async () => {
  const scope = { host: "dev.azure.com/acme", repository: "Shop/orbit" };
  const issues = page(
    await connected(
      "https://acme@dev.azure.com/acme/Shop/_git/orbit",
      { service: "azure", address: "acme", token: "a-1" },
      {
        "https://dev.azure.com": { authorization: basic("", "a-1"), answer: fakeAzure("Shop", "orbit") },
      },
    ),
  );
  const list = await issues.issueList(defaultFilters);
  expect(list).toMatchObject({ service: "Azure DevOps", creates: true, ...scope, next: null });
  expect(list.rows).toMatchObject([
    {
      number: 12,
      state: "OPEN",
      assignees: ["Sam"],
      labels: [{ name: "bug" }, { name: "search" }],
      url: "https://dev.azure.com/acme/Shop/_workitems/edit/12",
    },
    { number: 9, assignees: [] },
  ]);
  const numbers = async (filters: object) =>
    (await issues.issueList({ ...defaultFilters, ...filters }, null, scope)).rows.map(
      (row) => row.number,
    );
  // The project calls its finished state "Shipped".
  expect(await numbers({ status: "closed" })).toEqual([4]);
  expect(await numbers({ who: "assigned", labels: ["bug"] })).toEqual([12]);
  expect(await numbers({ assignee: "Kai" })).toEqual([]);
  expect(await numbers({ q: "user's" })).toEqual([9]);
  expect(await numbers({ q: "#12" })).toEqual([12]);
  await expect(numbers({ who: "mentioned" })).rejects.toThrow("mention");

  const detail = await issues.issueDetail({ ...scope, number: 12 });
  expect(detail).toMatchObject({
    body: "Clearing the query leaves the keyboard **without a focus target**.",
    comments: [{ author: "Maya", body: "I can reproduce this with the keyboard alone." }],
    older: "older",
    // The link to a pull request this token cannot see is left out.
    pulls: [{ host: scope.host, repository: "Shop/orbit", number: 41 }],
  });
  expect(detail.events.map(({ text }) => text)).toEqual([
    "moved to To Do",
    "added search",
    "assigned Sam",
  ]);
  expect(await issues.issueComments({ ...scope, number: 12 }, "older")).toMatchObject({
    comments: [{ body: "Reported by a customer." }],
    older: null,
  });
  // Work item 3 is in another project of the organization.
  for (const number of [3, 99])
    await expect(issues.issueDetail({ ...scope, number })).rejects.toThrow("not found");
  expect((await issues.issueOptions(scope)).assignees).toEqual(["Kai", "Maya", "Sam"]);
  expect(
    await issues.createIssue(scope, { title: "Add a key", body: "Use **K**.", labels: ["docs"] }),
  ).toMatchObject({ number: 13, url: "https://dev.azure.com/acme/Shop/_workitems/edit/13" });
  expect(await issues.issueDetail({ ...scope, number: 13 })).toMatchObject({
    title: "Add a key",
    body: "Use **K**.",
    labels: [{ name: "docs" }],
  });
});

test("turns the HTML of a work item into Markdown", () => {
  const read = (html: string) => htmlToMarkdown(html, "_(image)_");
  expect(
    read(
      '<div>Open <b>search</b> &amp; clear.<br></div><div><br></div><ol><li>type</li><li>press <code>Esc</code><ul><li>twice</li></ul></li></ol><div>See <a href="https://a.test/x?a=1&amp;b=2">the log</a>, <a href="#" data-vss-mention="1">@Kai</a><img src="https://dev.azure.com/x"></div>',
    ),
  ).toBe(
    "Open **search** & clear.\n\n1. type\n2. press `Esc`\n   - twice\n\nSee [the log](<https://a.test/x?a=1&b=2>), @Kai _(image)_",
  );
  expect(read("<pre><code>a  &lt; b<br>  c</code></pre><h2>Next</h2>")).toBe(
    "```\na  < b\n  c\n```\n\n## Next",
  );
  expect(read('<a href="javascript:alert(1)">x</a><script>')).toBe("x");
  expect(read("First line\nsecond &lt;line&gt;")).toBe("First line\nsecond <line>");
});

test("lists, reads and creates TanStack Source issues", async () => {
  const scope = { host: "source.tanstack.com", repository: "team/orbit" };
  const issues = page(
    await connected(
      "https://source.tanstack.com/team/orbit.git",
      { service: "tanstack", token: "t-1" },
      {
        "https://source.tanstack.com": {
          authorization: "Bearer t-1",
          answer: fakeTanstack(scope.repository),
        },
      },
    ),
  );
  const list = await issues.issueList(defaultFilters);
  expect(list).toMatchObject({ service: "TanStack Source", creates: true, ...scope, next: null });
  expect(list.rows).toMatchObject([
    { number: 12, assignees: ["sam"], labels: [{ name: "bug", color: "d9534f" }] },
    { number: 9 },
  ]);
  const numbers = async (filters: object) =>
    (await issues.issueList({ ...defaultFilters, ...filters }, null, scope)).rows.map(
      (row) => row.number,
    );
  expect(await numbers({ status: "closed" })).toEqual([4]);
  expect(await numbers({ who: "assigned" })).toEqual([12]);
  expect(await numbers({ who: "mentioned" })).toEqual([9]);
  expect(await numbers({ labels: ["docs", "bug"] })).toEqual([]);

  expect(await issues.issueDetail({ ...scope, number: 12 })).toMatchObject({
    commentCount: 1,
    comments: [{ author: "maya", body: "I can reproduce this with the keyboard alone." }],
    events: [{ text: "closed this" }, { actor: "maya", text: "reopened this" }],
    pulls: [{ ...scope, number: 41, url: "https://source.tanstack.com/@team/orbit/pull/41" }],
  });
  // Pull request 41 answers under the same address as an issue.
  for (const number of [41, 99])
    await expect(issues.issueDetail({ ...scope, number })).rejects.toThrow("not found");
  expect((await issues.issueOptions(scope)).assignees).toEqual(["kai", "maya", "sam"]);
  expect(
    await issues.createIssue(scope, { title: "Add a shortcut", body: "", labels: ["docs"] }),
  ).toMatchObject({ number: 13, url: "https://source.tanstack.com/@team/orbit/issues/13" });
  expect(await numbers({ labels: ["docs"] })).toEqual([13, 9]);
});

test("lists, reads and creates GitCafe issues", async () => {
  const scope = { host: "git.cafe", repository: "team/orbit" };
  const issues = page(
    await connected(
      "https://git.cafe/team/orbit.git",
      { service: "gitcafe", token: "c-1" },
      { "https://git.cafe": { authorization: "Bearer c-1", answer: fakeGitcafe(scope.repository) } },
    ),
  );
  const list = await issues.issueList(defaultFilters);
  expect(list).toMatchObject({ service: "GitCafe", creates: true, ...scope, next: null });
  expect(list.rows).toMatchObject([{ number: 12, state: "OPEN", assignees: ["sam"] }, { number: 9 }]);
  const numbers = async (filters: object) =>
    (await issues.issueList({ ...defaultFilters, ...filters }, null, scope)).rows.map(
      (row) => row.number,
    );
  expect(await numbers({ status: "closed" })).toEqual([4]);
  expect(await numbers({ who: "assigned" })).toEqual([12]);
  expect(await numbers({ assignee: "sam" })).toEqual([12]);
  expect(await numbers({ assignee: "nobody" })).toEqual([]);
  expect(await numbers({ labels: ["docs", "bug"] })).toEqual([]);
  await expect(numbers({ who: "mentioned" })).rejects.toThrow("mention you");

  expect(await issues.issueDetail({ ...scope, number: 12 })).toMatchObject({
    commentCount: 1,
    comments: [{ author: "maya", body: "I can reproduce this with the keyboard alone." }],
    reactions: [{ content: "HEART", count: 2 }],
    pulls: [{ ...scope, number: 41, url: "https://git.cafe/team/orbit/pulls/41" }],
  });
  await expect(issues.issueDetail({ ...scope, number: 99 })).rejects.toThrow("not found");
  expect(
    await issues.createIssue(scope, { title: "Add a shortcut", body: "", labels: ["docs"] }),
  ).toMatchObject({ number: 13, url: "https://git.cafe/team/orbit/issues/13" });
  expect(await numbers({ labels: ["docs"] })).toEqual([13, 9]);
  await expect(
    issues.createIssue(scope, { title: "Add a shortcut", body: "", labels: ["gone"] }),
  ).rejects.toThrow('no label "gone"');
});
