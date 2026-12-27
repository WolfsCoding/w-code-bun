import { github, githubEffects, runGitHub } from "@w-code/github";
import { restack } from "@w-code/workspace/restack";
import { actEffect } from "./githubActions";
import {
  createPull,
  pull,
  pullCommits,
  pullDraft,
  pullFiles,
  pullLinks,
  pullOptions,
  pulls,
  viewedFiles,
} from "./github";
import { checkLogs, rerunChecks } from "./githubRuns";
import { readReactions } from "./githubRemarks";
import type { PullLink } from "./model";
import type { PullProvider } from "./provider";

/** The pull requests of a checkout whose origin is on GitHub. */
export async function githubPulls(root: string, removeCredits = false): Promise<PullProvider> {
  const client = await github(root);
  const { host, repository } = client;
  const at = host && { host };
  /** Names the server, which is left out for github.com. */
  const placed = <T extends PullLink>(link: T): T =>
    host ? { ...link, host, url: `https://${host}/${link.repository}/pull/${link.number}` } : link;
  return {
    scope: { ...at, repository },
    async list(filters, after) {
      const page = await pulls(client, filters, after);
      return { ...page, ...at, rows: page.rows.map(placed) };
    },
    detail: async (ref) => placed(await pull(client, ref)),
    links: async (refs) => (await pullLinks(client, refs)).map(placed),
    files: (ref, page, commit) => pullFiles(client, ref, page, commit),
    commits: (ref) => pullCommits(client, ref),
    viewed: (ref) => viewedFiles(client, ref),
    reactions: async (_, ids) => readReactions(client, ids),
    async act(ref, action, signal) {
      const opened = await runGitHub(
        actEffect(githubEffects(client), ref, action, (stack) => restack(root, stack), removeCredits),
        signal,
      );
      return opened && { ...opened, ...at };
    },
    options: (search) => pullOptions(client, search),
    async draft(work, base) {
      const draft = await pullDraft(client, work, base);
      return { ...draft, existing: draft.existing && placed(draft.existing) };
    },
    create: async (work, input) => placed(await createPull(client, work, input)),
    logs: (runs, lines) => checkLogs(client, runs, lines),
    rerun: (runs, alone) => rerunChecks(client, runs, alone),
  };
}
