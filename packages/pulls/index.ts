import { github } from "../github";
import { restack } from "../workspace/restack";
import { act } from "./githubActions";
import { createPull, pull, pullDraft, pullFiles, pullOptions, pulls, viewedFiles } from "./github";
import { readReactions } from "./githubRemarks";
import type { PullProvider } from "./provider";

/** The pull requests of a checkout whose origin is on GitHub. */
export async function githubPulls(root: string): Promise<PullProvider> {
  const client = await github(root);
  return {
    scope: { repository: client.repository },
    list: (filters, after) => pulls(client, filters, after),
    detail: (ref) => pull(client, ref),
    files: (ref, page) => pullFiles(client, ref, page),
    viewed: (ref) => viewedFiles(client, ref),
    reactions: async (_, ids) => readReactions(client, ids),
    act: (ref, action) => act(client, ref, action, (stack) => restack(root, stack)),
    options: (search) => pullOptions(client, search),
    draft: (work, base) => pullDraft(client, work, base),
    create: (work, input) => createPull(client, work, input),
  };
}
