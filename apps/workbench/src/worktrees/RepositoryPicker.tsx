// Follows T3 Code's WorktreeRepositoriesControl.
import { useState } from "react";
import { ChevronDown, FolderGit2 } from "@w-code/icons";
import { Checkbox } from "../ui/Checkbox";
import { Popover } from "../ui/popover";

function labelOf(paths: string[], picked: string[], chosen: boolean) {
  if (!picked.length) return chosen ? "No other repositories" : "Choose repositories";
  if (picked.length === 1) return picked[0];
  return picked.length === paths.length ? "All repositories" : picked.length + " repositories";
}

/** Which repositories inside the project get a worktree beside the project's own. */
export function RepositoryPicker({
  paths,
  picked,
  chosen,
  busy,
  pick,
}: {
  paths: string[];
  picked: string[];
  /** Whether the user picked them, or decided for none. */
  chosen: boolean;
  busy: boolean;
  pick: (paths: string[]) => void;
}) {
  const [anchor, open] = useState<HTMLElement>();
  const label = labelOf(paths, picked, chosen);
  return (
    <>
      <button
        className="wt-place"
        aria-label={"Other repositories: " + label}
        data-tip="Other repositories in the new worktree"
        aria-haspopup="dialog"
        aria-expanded={!!anchor}
        disabled={busy}
        onClick={(e) => open(anchor ? undefined : e.currentTarget)}
      >
        <FolderGit2 />
        <span className="clip">{label}</span>
        <ChevronDown />
      </button>
      {anchor && (
        <Popover
          anchor={anchor}
          side="top"
          align="start"
          label="Repositories in the new worktree"
          className="tb-picker wt-repositories"
          onClose={() => open(undefined)}
        >
          <p>Each gets its own worktree on the thread’s branch.</p>
          <div className="scroll">
            {paths.map((path) => (
              <label key={path}>
                <Checkbox
                  checked={picked.includes(path)}
                  onChange={(e) =>
                    pick(
                      paths.filter((other) =>
                        other === path ? e.target.checked : picked.includes(other),
                      ),
                    )
                  }
                />
                <span className="clip">{path}</span>
              </label>
            ))}
          </div>
          {paths.length > 1 && (
            <div className="row">
              <button disabled={picked.length === paths.length} onClick={() => pick(paths)}>
                Select all
              </button>
              <button disabled={!picked.length} onClick={() => pick([])}>
                Select none
              </button>
            </div>
          )}
        </Popover>
      )}
    </>
  );
}
