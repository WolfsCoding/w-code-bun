import type { Fake } from "./index";

// Answers follow https://developer.atlassian.com/cloud/jira/platform/rest/v3.
const ago = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString().replace("Z", "+0000");
const sam = { accountId: "5b10", displayName: "Sam Rivers" };
const kai = { accountId: "5b11", displayName: "Kai Lindt" };
const paragraph = (...content: object[]) => ({ type: "paragraph", content });
const text = (value: string, ...marks: string[]) => ({
  type: "text",
  text: value,
  marks: marks.map((type) => ({ type })),
});
const doc = (...content: object[]) => ({ version: 1, type: "doc", content });

export function fakeJira(): Fake {
  const issue = (number: number, summary: string, more: object = {}) => ({
    key: "SHOP-" + number,
    fields: {
      summary,
      status: { name: "To Do", statusCategory: { key: "new" } },
      reporter: kai,
      assignee: sam as typeof sam | null,
      labels: ["checkout"],
      created: ago(7000 - number),
      updated: ago(600 - number * 10),
      resolutiondate: null as string | null,
      description: doc(
        paragraph(text("The total is "), text("wrong", "strong"), text(" with two coupons.")),
        {
          type: "bulletList",
          content: [{ type: "listItem", content: [paragraph(text("Add both coupons"))] }],
        },
      ) as unknown,
      ...more,
    },
  });
  const issues = [
    issue(31, "Total is wrong with two coupons"),
    issue(28, "Remember the last address", { assignee: null, labels: [] }),
    issue(22, "Show taxes", {
      status: { name: "Done", statusCategory: { key: "done" } },
      resolutiondate: ago(80),
    }),
  ];
  return async (request, url) => {
    const route = request.method + " " + url.pathname.replace("/rest/api/3", "");
    if (route === "GET /myself") return sam;
    if (route === "GET /project/search")
      return { values: [{ key: "SHOP", name: "Web shop" }], isLast: true };
    if (route === "GET /label") return { values: ["checkout", "mobile"], isLast: true };
    if (route === "GET /user/assignable/search" || route === "GET /user/search") return [sam, kai];
    if (route === "GET /issue/createmeta/SHOP/issuetypes")
      return {
        issueTypes: [
          { id: "3", name: "Sub-task", subtask: true },
          { id: "2", name: "Task", subtask: false },
        ],
      };
    if (route === "POST /search/jql") {
      const { jql } = (await request.json()) as { jql: string };
      const key = /key = "(.+?)"/.exec(jql)?.[1];
      if (key && !issues.some((item) => item.key === key))
        return Response.json(
          { errorMessages: [`An issue with key '${key}' does not exist for field 'key'.`] },
          { status: 400 },
        );
      const words = /text ~ "(.+?)"/.exec(jql)?.[1];
      const label = /labels = "(.+?)"/.exec(jql)?.[1];
      const found = issues.filter(
        ({ key: name, fields: item }) =>
          jql.startsWith('project = "SHOP"') &&
          (!jql.includes("!= Done") || item.status.name !== "Done") &&
          (!jql.includes(" = Done") || item.status.name === "Done") &&
          (!jql.includes("assignee = currentUser()") || item.assignee === sam) &&
          (!jql.includes(`assignee = "${kai.accountId}"`) ||
            item.assignee?.accountId === kai.accountId) &&
          (!label || item.labels.includes(label)) &&
          (!words || name === key || item.summary.toLowerCase().includes(words.toLowerCase())),
      );
      return { issues: found, isLast: true };
    }
    if (route === "POST /issue") {
      const { fields } = (await request.json()) as { fields: any };
      if (
        fields.project.key !== "SHOP" ||
        fields.issuetype.id !== "2" ||
        fields.description?.type !== "doc"
      )
        return Response.json(
          { errorMessages: [], errors: { description: "Invalid." } },
          { status: 400 },
        );
      const { summary, description, labels = [] } = fields;
      issues.unshift(
        issue(32, summary, {
          description,
          labels,
          reporter: sam,
          assignee: null,
          created: ago(0),
          updated: ago(0),
        }),
      );
      return Response.json({ id: "10032", key: "SHOP-32" }, { status: 201 });
    }
    const [, key, rest] = /^GET \/issue\/([A-Z]+-\d+)(\/comment)?$/.exec(route) ?? [];
    const found = issues.find((item) => item.key === key);
    if (!found) return;
    if (rest) {
      const start = Number(url.searchParams.get("startAt"));
      const all = [
        { id: "3", author: kai, body: doc(paragraph(text("The tax line is right."))), created: ago(15) },
        { id: "2", author: sam, body: doc(paragraph(text("Seen on mobile too."))), created: ago(65) },
        {
          id: "1",
          author: kai,
          body: doc(paragraph(text("Reported by a customer."))),
          created: ago(95),
        },
      ];
      return { comments: all.slice(start, start + 2), total: 3, startAt: start };
    }
    return {
      ...found,
      changelog: {
        histories: [
          {
            id: "9",
            author: sam,
            created: ago(50),
            items: [
              { field: "status", fromString: "Backlog", toString: "To Do" },
              { field: "labels", fromString: "", toString: "checkout" },
            ],
          },
        ],
      },
    };
  };
}
