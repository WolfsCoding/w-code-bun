// Which log and rerun belongs to a check follows T3 Code's GitHubPullRequestApi.ts. See NOTICE.md.
import { readJobLog, type GitHub } from "@w-code/github";
import { dotCom } from "@w-code/github/accounts";
import type { PullDetail } from "./model";
import type { CheckLog, CheckRerun } from "./provider";

type Run = PullDetail["runs"][number];
const NOT_A_JOB = "This check is not a GitHub Actions job, so GitHub holds nothing of it.";
const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The workflow run and job a check's address names, when they are this repository's. */
export function jobOf({ repository, host = dotCom }: Pick<GitHub, "repository" | "host">, url = "") {
  const match = /^https:\/\/([\w.:-]+)\/([\w.-]+\/[\w.-]+)\/actions\/runs\/(\d+)\/job\/(\d+)/.exec(url);
  return match?.[1] === host && match[2].toLowerCase() === repository.toLowerCase()
    ? { run: match[3], job: match[4] }
    : undefined;
}

/** The last `lines` lines, without the time GitHub puts before each and without colors. */
export function tail(log: string, lines: number) {
  const all = log
    .replace(/\x1b\[[\d;]*m/g, "")
    .trimEnd()
    .split(/\r?\n/)
    .map((line) => line.replace(/^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z /, ""));
  return {
    log: all.slice(-lines).join("\n"),
    ...(all.length > lines ? { cut: all.length - lines } : {}),
  };
}

export const checkLogs = (client: GitHub, runs: Run[], lines: number, read = readJobLog) =>
  Promise.all(
    runs.map(async ({ name, url }): Promise<CheckLog> => {
      const found = jobOf(client, url);
      if (!found) return { name, note: NOT_A_JOB };
      try {
        return { name, ...tail(await read(client.repository, found.job, client.host), lines) };
      } catch (error) {
        return { name, note: reason(error) };
      }
    }),
  );

/** Runs the failed jobs of each check's workflow again or, with `alone`, only the checks' own jobs. */
export async function rerunChecks(client: GitHub, runs: Run[], alone: boolean) {
  const asked = new Map<string, Promise<string | undefined>>();
  return Promise.all(
    runs.map(async ({ name, url }): Promise<CheckRerun> => {
      const found = jobOf(client, url);
      if (!found) return { name, started: false, note: NOT_A_JOB };
      const path = alone ? ["jobs", found.job, "rerun"] : ["runs", found.run, "rerun-failed-jobs"];
      const key = path.join("/");
      if (!asked.has(key))
        asked.set(
          key,
          client.write("POST", ["actions", ...path], {}).then(() => undefined, reason),
        );
      const note = await asked.get(key);
      return { name, started: !note, ...(note && { note }) };
    }),
  );
}
