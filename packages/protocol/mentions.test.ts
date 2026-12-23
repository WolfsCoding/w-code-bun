import { expect, test } from "bun:test";
import {
  findMentions,
  mentionedFolders,
  mentionLink,
  plainMentions,
  referenceLink,
  type Mention,
} from "./mentions";
import { titleSeed } from "./transcript";

const all: [string, Mention][] = [
  ["Fix [the] login", { kind: "thread", id: "a-1" }],
  ["orbit (old)", { kind: "project", id: "C:\\code\\orbit (old)" }],
  ["Opus 5.6", { kind: "model", provider: "claude", id: "vendor/opus-5.6[1m]" }],
  ["Trim the query", { kind: "pull", repository: "north/orbit", number: 12 }],
  ["Search is slow", { kind: "issue", repository: "north/orbit", number: 3 }],
];

test("a mention is a link that reads back as what it points at", () => {
  for (const [name, mention] of all)
    expect(findMentions("See " + mentionLink(name, mention) + ".")[0].mention).toEqual(mention);
  const text = all.map(([name, mention]) => mentionLink(name, mention)).join(" and ");
  expect(plainMentions(text)).toBe(
    "@Fix the login and @orbit (old) and @Opus 5.6 and #12 Trim the query and #3 Search is slow",
  );
  expect(mentionedFolders(text)).toEqual(["C:\\code\\orbit (old)"]);
  expect(titleSeed(text)).toStartWith("@Fix the login and @orbit (old)");
});

test("a pull request or issue of another service keeps its own address and is not looked up", () => {
  const item = { repository: "north/orbit", number: 12, title: "Trim [the] query", url: "" };
  expect(findMentions(referenceLink("pull", item))).toHaveLength(1);
  const url = "https://gitlab.com/north/orbit/-/merge_requests/12";
  const link = referenceLink("pull", { ...item, host: "gitlab.com", url });
  expect(link).toBe(`[#12 Trim the query](${url})`);
  expect(findMentions(link)).toEqual([]);
  const issue = { ...item, host: "linear.app/acme", key: "ENG-12", url };
  expect(referenceLink("issue", issue)).toStartWith("[ENG-12 Trim");
});

test("a link someone wrote is not a mention", () => {
  for (const text of [
    "[docs](https://github.com/north/orbit/pull/12)",
    "[@me](https://example.com)",
    "[@x](wcb:model/claude)",
    "[@x](wcb:thread/%zz)",
    "#12 and @someone",
  ])
    expect(findMentions(text)).toEqual([]);
});
