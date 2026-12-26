import { expect, test } from "bun:test";
import { issueWriter } from "./write";

test("writes go to the issues of the checkout's own repository, after a check", async () => {
  const sent: unknown[] = [];
  const writer = issueWriter(
    "/orbit",
    async () => ({ repository: "northstar/orbit" }),
    async <T>(...args: unknown[]) => {
      sent.push(args);
      const url = "https://github.com/northstar/orbit/issues/7";
      return { number: 7, title: "Accents", state: "closed", html_url: url } as T;
    },
  );
  expect(await writer.create(" Accents ", "", ["bug"])).toEqual({
    repository: "northstar/orbit",
    number: 7,
    title: "Accents",
    url: "https://github.com/northstar/orbit/issues/7",
  });
  await writer.comment(7, "Same here");
  await writer.setState(7, "closed");
  expect(sent).toEqual([
    ["northstar/orbit", "POST", "", { title: "Accents", body: "", labels: ["bug"] }],
    ["northstar/orbit", "POST", "/7/comments", { body: "Same here" }],
    ["northstar/orbit", "PATCH", "/7", { state: "closed" }],
  ]);
  expect(writer.create(" ", "", [])).rejects.toThrow("Enter a title.");
  expect(writer.comment(0, "x")).rejects.toThrow("Invalid issue number.");
  expect(sent).toHaveLength(3);
});

test("a failed repository lookup prevents every issue write", async () => {
  let sent = 0;
  const writer = issueWriter(
    "/orbit",
    async () => {
      throw Error("not a repository");
    },
    async () => {
      sent++;
      throw Error("unexpected write");
    },
  );
  await expect(writer.setState(1, "closed")).rejects.toMatchObject({
    _tag: "IssueError",
    operation: "connect",
    message: "not a repository",
  });
  expect(sent).toBe(0);
});
