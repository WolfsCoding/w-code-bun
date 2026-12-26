import type { Branches } from "@w-code/contracts";

export type RefChoice = {
  /** A remote branch has the remote's name in it, such as "origin/main". */
  name: string;
  /** The full name, such as "refs/heads/main". */
  ref: string;
  remote: boolean;
  /** The folder of another checkout that has it open. */
  elsewhere?: string;
  badge?: "current" | "worktree" | "remote" | "default";
};

/**
 * What a branch picker lists: `current` and the default branch, the other local ones, and the
 * remote ones that no local branch stands for.
 */
export function refChoices({ local, remote, default: main }: Branches, current: string) {
  const own = local.map(({ name, elsewhere }): RefChoice => {
    const badge =
      name === current ? "current" : elsewhere ? "worktree" : name === main ? "default" : undefined;
    return { name, ref: "refs/heads/" + name, remote: false, elsewhere, badge };
  });
  const rank = ({ name }: RefChoice) => (name === current ? 0 : name === main ? 1 : 2);
  own.sort((a, b) => rank(a) - rank(b));
  const stoodFor = new Set(local.flatMap(({ name, upstream }) => ["origin/" + name, upstream ?? ""]));
  const others = remote
    .filter((name) => !stoodFor.has(name))
    .map((name): RefChoice => ({ name, ref: "refs/remotes/" + name, remote: true, badge: "remote" }));
  return [...own, ...others];
}
