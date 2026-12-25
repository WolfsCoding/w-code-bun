import { github } from "../github";
import { restack } from "../workspace/restack";
import { act } from "./githubActions";
import {
  createPull,
  pull,
  pullCommits,
  pullDraft,
  pullFiles,
  pullOptions,
  pulls,
  viewedFiles,
} from "./github";
import { checkLogs, rerunChecks } from "./githubRuns";
import { readReactions } from "./githubRemarks";
import type { PullProvider } from "./provider";

/** The pull requests of a checkout whose origin is on GitHub. */
export async function githubPulls(root: string): Promise<PullProvider> {
  const client = await github(root);
  return {
    scope: { repository: client.repository },
    list: (filters, after) => pulls(client, filters, after),
    detail: (ref) => pull(client, ref),
    files: (ref, page, commit) => pullFiles(client, ref, page, commit),
    commits: (ref) => pullCommits(client, ref),
    viewed: (ref) => viewedFiles(client, ref),
    reactions: async (_, ids) => readReactions(client, ids),
    act: (ref, action) => act(client, ref, action, (stack) => restack(root, stack)),
    options: (search) => pullOptions(client, search),
    draft: (work, base) => pullDraft(client, work, base),
    create: (work, input) => createPull(client, work, input),
    logs: (runs, lines) => checkLogs(client, runs, lines),
    rerun: (runs, alone) => rerunChecks(client, runs, alone),
  };
}
