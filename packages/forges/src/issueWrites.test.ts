import { afterAll, expect, test } from "bun:test";
import type { IssueAction } from "@w-code/issues/types";
import { basic, type Fake } from "./fixtures";
import { fakeAzure } from "./fixtures/azure";
import { connected, issuePage, removeCheckouts } from "./fixtures/checkout";
import { fakeForgejo } from "./fixtures/forgejo";
import { fakeGitcafe } from "./fixtures/gitcafe";
import { fakeGitlab } from "./fixtures/gitlab";
import { fakeJira } from "./fixtures/jira";
import { fakeLinear } from "./fixtures/linear";
import { fakeTanstack } from "./fixtures/tanstack";
import { keepsAsMarkdown as keepsHtml } from "./html";
import type { SignIn } from "./services";

afterAll(removeCheckouts);

type Service = {
  signIn: SignIn;
  server: [address: string, authorization: string, answer: Fake];
  origin?: string;
  scope: { host: string; repository: string };
  number: number;
  /** The names to use, in the words of the service. */
  label: string;
  has: string;
  sam: string;
  other: string;
  close: string;
  reopen: string;
  closed: string;
};
const plain = {
  number: 12,
  label: "docs",
  has: "bug",
  sam: "sam",
  other: "kai",
  close: "Close issue",
  reopen: "Reopen issue",
  closed: "Closed",
};
const orbit = "team/orbit";
const services: Record<string, () => Service> = {
  GitLab: () => ({
    ...plain,
    signIn: { service: "gitlab", address: "https://git.acme.com", token: "1" },
    server: ["https://git.acme.com", "Bearer 1", fakeGitlab(orbit)],
    origin: "https://git.acme.com/team/orbit.git",
    scope: { host: "git.acme.com", repository: orbit },
  }),
  Forgejo: () => ({
    ...plain,
    signIn: { service: "forgejo", address: "https://code.acme.com", token: "1" },
    server: ["https://code.acme.com", "token 1", fakeForgejo(orbit)],
    origin: "https://code.acme.com/team/orbit.git",
    scope: { host: "code.acme.com", repository: orbit },
  }),
  "TanStack Source": () => ({
    ...plain,
    signIn: { service: "tanstack", token: "1" },
    server: ["https://source.tanstack.com", "Bearer 1", fakeTanstack(orbit)],
    origin: "https://source.tanstack.com/team/orbit.git",
    scope: { host: "source.tanstack.com", repository: orbit },
  }),
  GitCafe: () => ({
    ...plain,
    signIn: { service: "gitcafe", token: "1" },
    server: ["https://git.cafe", "Bearer 1", fakeGitcafe(orbit)],
    origin: "https://git.cafe/team/orbit.git",
    scope: { host: "git.cafe", repository: orbit },
    close: "Close as not planned",
    closed: "Not planned",
  }),
  "Azure DevOps": () => ({
    ...plain,
    signIn: { service: "azure", address: "acme", token: "1" },
    server: ["https://dev.azure.com", basic("", "1"), fakeAzure("Shop", "orbit")],
    origin: "https://acme@dev.azure.com/acme/Shop/_git/orbit",
    scope: { host: "dev.azure.com/acme", repository: "Shop/orbit" },
    sam: "Sam",
    other: "Kai",
    close: "Shipped",
    closed: "Shipped",
    reopen: "To Do",
  }),
  Linear: () => ({
    ...plain,
    signIn: { service: "linear", token: "1" },
    server: ["https://api.linear.app", "1", fakeLinear()],
    scope: { host: "linear.app/acme", repository: "ENG" },
    number: 24,
    label: "Feature",
    has: "Bug",
    other: "maya",
    close: "Done",
    closed: "Done",
    reopen: "In Review",
  }),
  Jira: () => ({
    ...plain,
    signIn: { service: "jira", address: "shop", email: "sam@acme.com", token: "1" },
    server: ["https://shop.atlassian.net", basic("sam@acme.com", "1"), fakeJira()],
    scope: { host: "shop.atlassian.net", repository: "SHOP" },
    number: 31,
    label: "mobile",
    has: "checkout",
    sam: "Sam Rivers",
    other: "Kai Lindt",
    close: "Done (Resolve)",
    closed: "Done",
    reopen: "In Progress",
  }),
};
async function open({ signIn, server, scope, origin, number }: Service) {
  const [address, authorization, answer] = server;
  const site = await connected(origin ?? "https://github.com/acme/orbit.git", signIn, {
    [address]: { authorization, answer },
  });
  const issues = issuePage(site);
  const ref = { ...scope, number };
  return {
    issues,
    ref,
    read: (at = number) => issues.issueDetail({ ...scope, number: at }),
    act: (action: IssueAction, at = number) => issues.issueAction({ ...scope, number: at }, action),
    async move(name: string) {
      const { statuses } = await issues.issueDetail(ref);
      const status = statuses.find((item) => item.name === name);
      if (!status) throw Error(`No ${name} in ${statuses.map((item) => item.name)}`);
      await issues.issueAction(ref, { kind: "status", status: status.id });
      return issues.issueDetail(ref);
    },
  };
}

for (const [name, service] of Object.entries(services))
  test(`comments on, edits, sorts, closes and reopens a ${name} issue`, async () => {
    const { label, has, sam, other, close, closed, reopen, ...rest } = service();
    const { read, act, move } = await open({ ...rest } as Service);
    const { title, body, commentCount } = await read();

    await act({ kind: "comment", body: "Fixed in **main**." });
    const commented = await read();
    expect(commented.comments.at(-1)).toMatchObject({ body: "Fixed in **main**." });
    expect(commented.comments.at(-1)).not.toHaveProperty("internal");
    expect(commented.commentCount).toBeGreaterThanOrEqual(commentCount);

    await act({ kind: "edit", field: "title", text: "A better title", from: title });
    await act({ kind: "edit", field: "body", text: "Now **clear**.", from: body });
    expect(await read()).toMatchObject({ title: "A better title", body: "Now **clear**." });
    await expect(act({ kind: "edit", field: "title", text: "Mine", from: title })).rejects.toThrow(
      "changed on " + name,
    );

    const labels = async () => (await read()).labels.map((item) => item.name).toSorted();
    await act({ kind: "labels", add: [label], remove: [] });
    expect(await labels()).toContain(label);
    expect(await labels()).toContain(has);
    await act({ kind: "labels", add: [], remove: [has] });
    expect(await labels()).not.toContain(has);

    await act({ kind: "assignees", add: [other], remove: [sam] });
    expect((await read()).assignees).toEqual([other]);
    await act({ kind: "assignees", add: [], remove: [other] });
    expect((await read()).assignees).toEqual([]);

    expect(await move(close)).toMatchObject({ state: "CLOSED", status: closed });
    expect(await move(reopen)).toMatchObject({ state: "OPEN" });
    await expect(act({ kind: "status", status: "nonsense" })).rejects.toThrow("cannot move there");
  });

test("says what GitLab, GitCafe and Jira do not let an account do", async () => {
  const gitlab = await open(services.GitLab());
  expect((await gitlab.read(9)).can).toEqual(["comment"]);
  await expect(gitlab.act({ kind: "labels", add: ["bug"], remove: [] }, 9)).rejects.toThrow(
    "GitLab does not let you",
  );
  // The free plan keeps one assignee and answers as if nothing was wrong.
  await expect(gitlab.act({ kind: "assignees", add: ["kai"], remove: [] })).rejects.toThrow(
    "GitLab kept only sam",
  );
  expect((await (await open(services.GitCafe())).read(9)).can).toEqual(["comment"]);
  expect((await (await open(services.Jira())).read(22)).can).not.toContain("assignees");
});

test("offers the states of a Linear team in the order of its board", async () => {
  const { read, act } = await open(services.Linear());
  const detail = await read();
  expect(detail.status).toBe("In Progress");
  expect(detail.statuses.map(({ name }) => name)).toEqual(["Backlog", "In Review", "Done", "Canceled"]);
  expect(detail.statuses.at(-1)).toMatchObject({ state: "CLOSED", stateReason: "NOT_PLANNED" });
  await expect(act({ kind: "assignees", add: ["maya"], remove: [] })).rejects.toThrow(
    "one assignee at most",
  );
});

test("keeps a service desk comment internal unless it is meant for the customer", async () => {
  const jira = services.Jira();
  jira.server[2] = fakeJira("service_desk");
  const { read, act } = await open(jira);
  expect((await read()).serviceDesk).toBe(true);
  await act({ kind: "comment", body: "The coupon table is wrong." });
  await act({ kind: "comment", body: "We are on it.", toCustomer: true });
  const [note, reply] = (await read()).comments;
  expect(note).toMatchObject({ body: "The coupon table is wrong.", internal: true });
  expect(reply.body).toBe("We are on it.");
  expect(reply.internal).toBeUndefined();
});

test("does not rewrite a description it would damage", async () => {
  for (const [service, number, where] of [
    [services.Jira, 28, "Jira"],
    [services["Azure DevOps"], 6, "Azure DevOps"],
  ] as const) {
    const { read, act } = await open(service());
    const { body, bodyLocked } = await read(number);
    expect(bodyLocked).toContain("Edit it in " + where);
    await expect(act({ kind: "edit", field: "body", text: "New", from: body }, number)).rejects.toThrow(
      "would be lost",
    );
  }
  expect(keepsHtml('<div>Open <b>search</b><br></div><ul><li><a href="x">log</a></li></ul>')).toBe(true);
  for (const html of [
    "<table><tr><td>a</td></tr></table>",
    '<a href="#" data-vss-mention="1">@Kai</a>',
    '<span style="color:red">x</span>',
    "<u>x</u>",
  ])
    expect(keepsHtml(html)).toBe(false);
});
