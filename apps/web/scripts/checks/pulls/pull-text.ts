// Shows what people write on GitHub: images, HTML, tables and tasks. See pullPage.ts.
import assert from "node:assert/strict";

import { fakePull } from "@w-code/testing/fakeGithub";
import { pullPage } from "@w-code/testing/pullPage";

const picture = (width: number, height: number, fill: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" rx="8" fill="${fill}"/></svg>`;
const upload = "https://github.com/user-attachments/assets/0b1c-private";
const body = [
  "<!-- Describe your change -->",
  "Search now matches **names and tags**.\nIt ignores case. See https://github.com/northstar/orbit/pull/283.",
  "- [ ] [Search tests](https://example.com/tests) pass\n- [x] Works with the keyboard\n  - [ ] In Safari too",
  "| Query | Before | After |\n| :-- | --: | --: |\n| `maps` | 0 | 3 |\n| `MAPS` | 0 | 3 |",
  `![Results by tag](${upload})`,
  '<p align="center"><img src="https://example.com/logo.png" alt="Orbit logo" width="40"> <b>Orbit</b><script>window.hacked = 1</script></p>',
  '<table>\n<tr><th>Light</th><th>Dark</th></tr>\n<tr><td><img src="https://example.com/light.png" alt="Light results"></td><td><img src="https://example.com/dark.png" alt="Dark results" onerror="window.hacked = 1"></td></tr>\n</table>',
  "\\[Search\\] [A local file](docs/search.md), [the guide](../blob/main/docs/guide.md) and ![gone](https://example.com/gone.png)",
].join("\n\n");
const pulls = [
  {
    ...fakePull(284, "Make project search match names and tags"),
    body,
    comments: [
      { author: "maya", body: "Left:\n- [ ] Trim the term", minutes: 20 },
      { author: "kai", body: "- [ ] Not yours", minutes: 10 },
    ],
  },
  fakePull(283, "Keep keyboard focus on the active result", "kai"),
];
await pullPage(pulls, async (view) => {
  const { page, github, detail, last, open, tab, refresh, shot } = view;
  const asked: string[] = [];
  await page.route(/^https:/, (route) => {
    const url = route.request().url();
    asked.push(url);
    const body = url.includes("logo")
      ? picture(40, 40, "#7c5cff")
      : /private-user-images|light|dark/.test(url) &&
        picture(480, 200, url.includes("dark") ? "#223" : "#cde");
    return body
      ? route.fulfill({ contentType: "image/svg+xml", body })
      : route.fulfill({ status: 404, body: "Not Found" });
  });
  await open(284);
  const text = detail.locator(".pr-markdown").first();
  const image = (name: string) => text.getByRole("button", { name: "View " + name });
  const drawn = (name: string) =>
    image(name)
      .locator("img")
      .evaluate((img: HTMLImageElement) => img.decode().then(() => img.naturalWidth));

  // An upload to a private repository answers only at the address GitHub signs.
  await image("Results by tag").locator('img[src*="private-user-images"]').waitFor();
  assert.equal(await drawn("Results by tag"), 480);
  assert(asked.includes(upload));
  assert(asked.some((url) => url.endsWith("?a=1&jwt=token")));

  // HTML keeps its pictures, words and tables, and nothing in it runs.
  assert.equal(await drawn("Orbit logo"), 40);
  assert.equal(await text.getByRole("table").count(), 2);
  assert.equal(await text.getByRole("table").last().getByRole("button", { name: "View" }).count(), 2);
  assert.equal(await page.evaluate(() => (window as { hacked?: number }).hacked), undefined);
  assert.equal(await text.getByText("Describe your change").count(), 0);
  assert.equal(await text.locator("br").first().count(), 1);
  assert.equal(await text.getByText("A local file").getByRole("link").count(), 0);
  await text.getByText("[Search] A local file").waitFor();
  assert.equal(
    await text.getByRole("link", { name: "the guide" }).getAttribute("href"),
    "https://github.com/northstar/orbit/blob/main/docs/guide.md",
  );
  await text.getByRole("button", { name: "Image unavailable · gone" }).waitFor();
  await shot("text");
  await text.getByRole("table").last().scrollIntoViewIfNeeded();
  await shot("text-images");
  await page.setViewportSize({ width: 620, height: 824 });
  await text.getByRole("table").first().scrollIntoViewIfNeeded();
  await shot("text-narrow");
  assert(await detail.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await page.setViewportSize({ width: 1550, height: 824 });
  await image("Light results").click();
  const viewer = page.getByRole("dialog", { name: "Light results" });
  await viewer.getByText("3 / 4").waitFor();
  await shot("text-viewer");
  await viewer.getByRole("button", { name: "Close" }).click();

  // A tick changes the description, unless someone changed it in the meantime.
  const task = (name: string) =>
    detail.locator("li").filter({ hasText: name }).last().getByRole("checkbox").first();
  await task("Search tests").click();
  await page.waitForFunction(() => !document.querySelector(".pr-markdown input:disabled"));
  assert.deepEqual(last(), {
    name: "updatePullRequest",
    input: { pullRequestId: "PR_284", body: body.replace("- [ ] [Search", "- [x] [Search") },
  });
  assert(await task("Search tests").isChecked());
  github.find(284).body = "Someone else was faster.";
  await task("In Safari too").click();
  await detail.getByRole("alert").getByText("changed on GitHub", { exact: false }).waitFor();
  assert(!(await task("In Safari too").isChecked()));
  github.find(284).body = body;
  await refresh();

  // In comments only your own tasks answer.
  await tab("Timeline");
  assert(await task("Not yours").isDisabled());
  await task("Trim the term").click();
  await page.waitForFunction(
    () => document.querySelectorAll(".pr-markdown input:disabled").length === 1,
  );
  assert.deepEqual(last(), {
    name: "updateIssueComment",
    input: { id: "C_284_0", body: "Left:\n- [x] Trim the term" },
  });
  await tab("Summary");

  // A link to a pull request opens it here.
  await text.getByRole("link", { name: "https://github.com/northstar/orbit/pull/283" }).click();
  await detail.getByRole("link", { name: "#283" }).waitFor();
});
console.log("Verified images, signed uploads, HTML, tables and tasks.");
