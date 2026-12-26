// Follows T3 Code's useMultipleModelSend: one thread per model, each in a worktree of its own.
import { heldAccess } from "@w-code/agents/providers";
import type { Thread } from "@w-code/contracts";
import type { callIn } from "../app/api";
import { createThread, titleSeed } from "../app/state";
import { baseOf, freeBranch, pickedBase, pickedRepositories, takenBranches } from "../worktrees/start";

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
  const name = [subject, trimmed(words(model))].filter(Boolean).join("-") || "thread";
  return freeBranch(folder + name, taken);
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
    const start = (await call(root, "git")).checkout && (await call(root, "worktreeStart"));
    if (start === null)
      throw Error("Each model needs a worktree. Open the repository root and make a first commit.");
    const base = start && baseOf(start, pickedBase(source));
    const taken = start ? takenBranches(start) : [];
    const repositories = start ? pickedRepositories(source, start) : [];
    // One at a time: Git locks the repository while it adds a worktree.
    for (const pick of picks)
      try {
        let { worktree } = source;
        if (base) {
          const branch = branchFor(branchPrefix, draft, pick.model, taken);
          taken.push(branch);
          const { fromRemote } = source.start?.kind === "worktree" ? source.start : {};
          const request = { kind: "create", branch, ...base, fromRemote, repositories } as const;
          worktree = (await call(root, "openWorktree", request)).root;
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
