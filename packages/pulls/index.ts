import { github } from "../github";
import { restack, type StackRebase } from "../workspace/restack";
import { act } from "./githubActions";
import { createPull, pull, pullDraft, pullFiles, pullOptions, pulls, viewedFiles } from "./github";
import type { PullProvider } from "./provider";

function githubPulls(client: Awaited<ReturnType<typeof github>>, rebase: StackRebase): PullProvider {
  return {
    list: (filters, after) => pulls(client, filters, after),
    detail: (ref) => pull(client, ref),
    files: (ref, page) => pullFiles(client, ref, page),
    viewed: (ref) => viewedFiles(client, ref),
    act: (ref, action) => act(client, ref, action, rebase),
    options: (search) => pullOptions(client, search),
    draft: (work, base) => pullDraft(client, work, base),
    create: (work, input) => createPull(client, work, input),
  };
}

/** The service that hosts this checkout's origin. Another service is chosen here. */
export async function pullProvider(root: string): Promise<PullProvider> {
  return githubPulls(await github(root), (stack) => restack(root, stack));
}
