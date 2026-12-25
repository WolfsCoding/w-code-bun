import { ChevronDown, GitBranch } from "@w-code/icons";
import { BranchPicker, Drift, type BranchTools } from "./BranchPicker";

/** WebStorm's branch widget. The picker shows at `anchor`, which can be another button. */
export function BranchSwitcher({
  anchor,
  open,
  ...props
}: BranchTools & { anchor: HTMLElement | null; open: (anchor: HTMLElement | null) => void }) {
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
        aria-expanded={!!anchor?.matches(".wc-branch")}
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
