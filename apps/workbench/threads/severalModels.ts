// Follows T3 Code's useMultipleModelSend: one thread per model, each in a worktree of its own.
import { heldAccess } from "../../../packages/agents/providers";
import type { Thread, WorktreeCatalog } from "../../../packages/protocol";
import type { callIn } from "../app/api";
import { createThread, titleSeed } from "../app/state";

export type ModelPick = Pick<Thread, "provider" | "account" | "model">;

const words = (text: string) =>
  text
    .normalize("NFKD")
    .toLowerCase()
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9]+/g, "-");
const trimmed = (text: string) => text.replace(/^-+|-+$/g, "");

/** A branch named after the prompt and the model. `taken` are the branches there are. */
export function branchFor(prefix: string, prompt: string, model: string, taken: string[]) {
  const subject = trimmed(words(titleSeed(prompt)).slice(0, 40));
  const folder = prefix && prefix.replace(/\/+$/, "") + "/";
  const name = folder + [subject, trimmed(words(model))].filter(Boolean).join("-");
  const used = new Set(taken.map((branch) => branch.toLowerCase()));
  for (let n = 1; ; n++) {
    const branch = n === 1 ? name : name + "-" + n;
    if (!used.has(branch.toLowerCase())) return branch;
  }
}

/** The branch checked out in the folder the catalog is of, which the worktrees start from. */
export function baseOf({ trees, bases }: WorktreeCatalog) {
  if (!bases.length) throw Error("Make a first commit before you send to several models.");
  const branch = trees.find((tree) => tree.current)?.branch;
  const base = bases.find(({ ref }) => ref === branch);
  if (!base) throw Error("Check out a branch before you send to several models.");
  return base;
}

/**
 * Sends the unsent message of `source` to each model in a thread of its own, and returns the
 * models that could not start. In a project with Git each thread gets a worktree.
 */
export async function sendToModels(input: {
  source: Thread;
  picks: ModelPick[];
  root: string;
  branchPrefix: string;
  call: typeof callIn;
  send: (thread: Thread) => void;
}): Promise<{ failed: ModelPick[]; error?: unknown }> {
  const { source, picks, root, branchPrefix, call, send } = input;
  const { draft, attachments, access, effort, group } = source;
  const failed: ModelPick[] = [];
  let error: unknown;
  try {
    const catalog = (await call(root, "git")).checkout && (await call(root, "worktrees"));
    const base = catalog && baseOf(catalog);
    const taken = catalog ? catalog.bases.map(({ ref }) => ref) : [];
    // One at a time: Git locks the repository while it adds a worktree.
    for (const pick of picks)
      try {
        let { worktree } = source;
        if (base) {
          const branch = branchFor(branchPrefix, draft, pick.model, taken);
          taken.push(branch);
          worktree = (await call(root, "openWorktree", { kind: "create", branch, ...base })).root;
        }
        send({
          ...createThread(pick.provider, { project: source.project, worktree }),
          ...pick,
          access: heldAccess(pick.provider, access),
          ...{ draft, attachments, effort },
          ...(group && { group }),
        });
      } catch (e) {
        failed.push(pick);
        error ??= e;
      }
  } catch (e) {
    return { failed: picks, error: e };
  }
  return { failed, error };
}
