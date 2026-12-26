import { Effect } from "effect";
import { pullIO, type PullError } from "./effects";
// Which log and rerun belongs to a check follows T3 Code's GitHubPullRequestApi.ts. See NOTICE.md.
import {
  jobLogEffect,
  githubEffects,
  readJobLog,
  runGitHub,
  type GitHubRequirements,
  type GitHub,
} from "@w-code/github";
import { dotCom } from "@w-code/github/accounts";
import type { PullDetail } from "./model";
import type { CheckLog, CheckRerun } from "./provider";

type Run = PullDetail["runs"][number];
const NOT_A_JOB = "This check is not a GitHub Actions job, so GitHub holds nothing of it.";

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

export const logs = (client: GitHub, runs: Run[], lines: number, read = readJobLog) =>
  Effect.forEach(
    runs,
    ({ name, url }): Effect.Effect<CheckLog, never, GitHubRequirements> => {
      const found = jobOf(client, url);
      if (!found) return Effect.succeed({ name, note: NOT_A_JOB });
      const source: Effect.Effect<
        string,
        Effect.Error<ReturnType<typeof jobLogEffect>> | PullError,
        GitHubRequirements
      > =
        read === readJobLog
          ? jobLogEffect(client.repository, found.job, client.host)
          : pullIO("job log", (signal) => read(client.repository, found.job, client.host, signal));
      return source.pipe(
        Effect.match({
          onSuccess: (text) => ({ name, ...tail(text, lines) }),
          onFailure: (error) => ({ name, note: error.message }),
        }),
      );
    },
    { concurrency: 4 },
  );

export const checkLogs = (...args: Parameters<typeof logs>) => runGitHub(logs(...args));

/** Runs the failed jobs of each check's workflow again or, with `alone`, only the checks' own jobs. */
export const rerun = Effect.fn("pulls.rerun")(function* (client: GitHub, runs: Run[], alone: boolean) {
  const api = githubEffects(client);
  const keys = runs.map(({ url }) => {
    const found = jobOf(client, url);
    if (!found) return;
    return alone ? `jobs/${found.job}/rerun` : `runs/${found.run}/rerun-failed-jobs`;
  });
  const targets = [...new Set(keys.filter((key) => key !== undefined))];
  const answers = yield* Effect.forEach(
    targets,
    (key) =>
      api.write("POST", ["actions", ...key.split("/")], {}).pipe(
        Effect.match({
          onSuccess: () => [key, undefined] as const,
          onFailure: (error) => [key, error.message] as const,
        }),
      ),
    { concurrency: 4 },
  );
  const notes = new Map(answers);
  return runs.map(({ name }, index): CheckRerun => {
    const key = keys[index];
    const note = key ? notes.get(key) : NOT_A_JOB;
    return { name, started: !note, ...(note && { note }) };
  });
});

export const rerunChecks = (...args: Parameters<typeof rerun>) => runGitHub(rerun(...args));
