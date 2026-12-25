// Adapted from T3 Code's GitActionsControl.logic.ts and packages/shared/src/git.ts.
import type { Repo } from "../../../packages/protocol";
import type { PublishState } from "../../../packages/protocol/publish";
import { looksSecret } from "../../../packages/workspace/secrets";

type Checkout = NonNullable<Repo["checkout"]>;
/** What one press does, in this order. */
export type Plan = { commit?: boolean; push?: boolean; pull?: boolean };
export type Next = { label: string } & (
  { plan: Plan } | { open: "publish" } | { update: true } | { hint: string }
);

function planLabel({ commit, push, pull }: Plan) {
  if (commit) return pull ? "Commit, Push & PR" : push ? "Commit & Push" : "Commit";
  return pull ? (push ? "Push & Create PR" : "Create PR") : "Push";
}

/** What the main button does as the checkout stands now. */
export function nextAction(
  { branch, checkout }: { branch: string; checkout: Checkout },
  { origin, main, beyond, pulls }: PublishState,
  hasPull: boolean,
): Next {
  const { head, ahead, behind } = checkout;
  const attached = branch !== "(detached)";
  const published = checkout.upstream === "origin/" + branch;
  // Without a main branch at origin there is nothing to open a pull request against.
  const pull = pulls && !!main && branch !== main && !hasPull;
  const act = (plan: Plan): Next => ({ label: planLabel(plan), plan });
  if (checkout.staged.length + checkout.unstaged.length) {
    if (!attached || !origin || (published && behind)) return act({ commit: true });
    return act({ commit: true, push: true, pull });
  }
  const idle = (hint: string): Next => ({ label: "Commit", hint });
  if (!head) return idle("There is nothing to commit yet.");
  if (!origin) return { label: "Publish Repository", open: "publish" };
  if (!attached) return idle("Switch to a branch before pushing.");
  if (published && behind)
    return ahead
      ? { label: "Push", hint: "The branch and origin both have new commits. Update the branch first." }
      : { label: "Pull", update: true };
  if (!published || ahead)
    return !published && main && branch !== main && !beyond
      ? idle("There is nothing to commit or push.")
      : act({ push: true, pull: pull && beyond > 0 });
  return pull && beyond ? act({ pull: true }) : idle("The branch is up to date.");
}

/** New files whose name suggests keys or passwords. They are committed only once someone checks them. */
export const heldBack = ({ unstaged }: Checkout) =>
  unstaged.filter((file) => file.status === "?" && looksSecret(file.path)).map((file) => file.path);

/** A free branch name for a commit with this subject. */
export function featureBranch(subject: string, taken: readonly string[]) {
  const slug = subject
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[\p{M}'"`]/gu, "")
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 64)
    .replace(/^-+|-+$/g, "");
  const names = taken.map((name) => name.toLowerCase());
  // Git keeps branches as files, so a name cannot also be the folder of another one.
  const used = (name: string) => names.some((other) => other === name || other.startsWith(name + "/"));
  const free = (name: string, clash: (name: string) => boolean) => {
    let result = name;
    for (let suffix = 2; clash(result); suffix++) result = name + "-" + suffix;
    return result;
  };
  const folder = free("feature", (name) => names.includes(name));
  return free(folder + "/" + (slug || "update"), used);
}
