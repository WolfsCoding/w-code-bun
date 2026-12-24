import { github } from "../github";
import { restack } from "../workspace/restack";
import { act } from "./githubActions";
import { createPull, pull, pullDraft, pullFiles, pullOptions, pulls, viewedFiles } from "./github";
import type { PullLink } from "./model";
import type { PullProvider } from "./provider";

/** The pull requests of a checkout whose origin is on GitHub. */
export async function githubPulls(root: string): Promise<PullProvider> {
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
    files: (ref, page) => pullFiles(client, ref, page),
    viewed: (ref) => viewedFiles(client, ref),
    act: (ref, action) => act(client, ref, action, (stack) => restack(root, stack)),
    options: (search) => pullOptions(client, search),
    async draft(work, base) {
      const draft = await pullDraft(client, work, base);
      return { ...draft, existing: draft.existing && placed(draft.existing) };
    },
    create: async (work, input) => placed(await createPull(client, work, input)),
  };
}
