import { expect, test } from "bun:test";
import type { PullDetail } from "@w-code/pulls/model";
import { patchesForAgent, pullForAgent, shortReport } from "./readPull";

const log = "line of a log\n".repeat(40);
const report = `<!-- state: ${"x".repeat(200)} -->\n## Coverage fell\n<details><summary><img alt="failed" src="x"> 3 files</summary>\n${log}<details>${log}</details></details>\n\nSee \`<details>\`.`;

test("a report keeps what it shows at first and says what is folded away", () => {
  const short = shortReport(report);
  expect(short).toMatch(
    /^## Coverage fell\n\[failed 3 files: \d+ characters left out\]\n\nSee `<details>`\.$/,
  );
  expect(shortReport("<details>a</details> <details open>")).toBe("<details>a</details> <details open>");
});

test("an agent reads the checks it can act on, and every word of people and reviews", () => {
  const event = { id: "1", author: "ci", date: "2026-01-01", body: report };
  const detail = {
    ...{ number: 7, id: "PR", can: ["merge"], verdicts: ["comment"], service: "GitHub" },
    labels: [{ name: "bug", color: "ff0000" }],
    runs: ["SUCCESS", "SKIPPED", "NEUTRAL", "FAILURE", "IN_PROGRESS"].map((state) => ({
      name: state,
      state,
    })),
    events: [{ ...event, bot: true }, event, { ...event, bot: true, state: "COMMENTED" }],
  } as Partial<PullDetail> as PullDetail;
  const read = pullForAgent(detail);
  expect(read.runs.map((run) => run.name)).toEqual(["FAILURE", "IN_PROGRESS"]);
  expect(read.passedOrSkipped).toBe(3);
  expect(read.labels).toEqual(["bug"]);
  expect(read).not.toHaveProperty("can");
  expect(read.events.map(({ body }) => body === report)).toEqual([false, true, true]);
  const all = pullForAgent(detail, true);
  expect(all.runs).toHaveLength(5);
  expect(all.events.every(({ body }) => body === report)).toBeTrue();
});

test("a page of changes stays short, and one file can be read whole", () => {
  const files = Array.from({ length: 30 }, (_, i) => ({
    filename: `${i}.ts`,
    patch: "+x\n".repeat(9000),
  }));
  const read = patchesForAgent([...files, { filename: "logo.png", patch: undefined }]);
  expect(read).toHaveLength(31);
  expect(JSON.stringify(read).length).toBeLessThan(90_000);
  expect(read[0].patch).toEndWith("… 19000 more characters. Pass its name as `path` for all.");
  expect(patchesForAgent(files, "4.ts")).toEqual([files[4]]);
  expect(() => patchesForAgent(files, "gone.ts")).toThrow("not on this page");
});
