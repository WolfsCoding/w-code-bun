import { useState } from "react";
import { ChevronDown, GitBranch } from "@w-code/icons";
import { BranchPicker, Drift, type BranchTools } from "./BranchPicker";

/** WebStorm's branch widget. */
export function BranchSwitcher(props: BranchTools) {
  const [anchor, open] = useState<HTMLButtonElement | null>(null);
  const { branch, checkout } = props.repo;
  const name = branch === "(detached)" ? "Detached HEAD" : branch;
  const { ahead = 0, behind = 0, upstream } = checkout ?? {};
  return (
    <>
      <button
        className="wc-project wc-branch"
        data-tip={
          ahead || behind
            ? `${name}\n${behind} behind and ${ahead} ahead of ${upstream}`
            : "Git branches"
        }
        aria-label={"Branch: " + name}
        aria-haspopup="dialog"
        aria-expanded={!!anchor}
        onClick={(e) => open(anchor ? null : e.currentTarget)}
      >
        <GitBranch />
        <span className="clip">{name}</span>
        <Drift ahead={ahead} behind={behind} />
        <ChevronDown />
      </button>
      {anchor && <BranchPicker {...props} name={name} anchor={anchor} close={() => open(null)} />}
    </>
  );
}
