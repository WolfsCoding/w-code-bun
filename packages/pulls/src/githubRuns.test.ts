import { expect, test } from "bun:test";
import type { GitHub } from "@w-code/github";
import { checkLogs, jobOf, rerunChecks, tail } from "./githubRuns";

const job = (run: number, id: number) =>
  `https://github.com/northstar/orbit/actions/runs/${run}/job/${id}`;
const runs = [
  { name: "Lint", state: "FAILURE", url: job(1, 11) },
  { name: "Test", state: "FAILURE", url: job(1, 12) },
  { name: "Preview", state: "FAILURE", url: "https://example.com/deploy/1" },
];
function github(refused?: string) {
  const writes: string[] = [];
  const client = {
    repository: "Northstar/Orbit",
    async write(method: string, path: (string | number)[]) {
      writes.push(method + " " + path.join("/"));
      if (refused) throw Error(refused);
    },
  } as unknown as GitHub;
  return { client, writes };
}

test("a check belongs to a job only in the same repository", () => {
  const repository = "northstar/orbit";
  const found = { run: "3", job: "4" };
  expect(jobOf({ repository }, job(3, 4) + "?pr=1")).toEqual(found);
  expect(jobOf({ repository: "someone/else" }, job(3, 4))).toBeUndefined();
  expect(jobOf({ repository })).toBeUndefined();
  const enterprise = { repository, host: "ghe.example.com" };
  expect(jobOf(enterprise, job(3, 4))).toBeUndefined();
  expect(jobOf(enterprise, job(3, 4).replace("github.com", enterprise.host))).toEqual(found);
});

test("the end of a log comes without times and colors", () => {
  const log =
    "\uFEFF2026-07-01T10:00:00.1234567Z one\r\n2026-07-01T10:00:01.0Z \x1b[31mtwo\x1b[0m\nthree\n";
  expect(tail(log, 2)).toEqual({ log: "two\nthree", cut: 1 });
  expect(tail(log, 5)).toEqual({ log: "one\ntwo\nthree" });
});

test("each check gets its log or the reason why there is none", async () => {
  const read = async (_: string, id: string) => {
    if (id === "12") throw Error("GitHub could not find this resource.");
    return "log of " + id;
  };
  expect(await checkLogs(github().client, runs, 10, read)).toEqual([
    { name: "Lint", log: "log of 11" },
    { name: "Test", note: "GitHub could not find this resource." },
    { name: "Preview", note: expect.stringContaining("not a GitHub Actions job") },
  ]);
});

test("failed checks of one workflow run again together, and a named one alone", async () => {
  const all = github();
  const started = await rerunChecks(all.client, runs, false);
  expect(all.writes).toEqual(["POST actions/runs/1/rerun-failed-jobs"]);
  expect(started.map((check) => check.started)).toEqual([true, true, false]);
  const one = github("This job cannot be rerun.");
  expect(await rerunChecks(one.client, [runs[1]], true)).toEqual([
    { name: "Test", started: false, note: "This job cannot be rerun." },
  ]);
  expect(one.writes).toEqual(["POST actions/jobs/12/rerun"]);
});
