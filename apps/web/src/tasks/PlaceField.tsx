// Follows the workspace and gate script fields of T3 Code's ScheduledTasksSettings.
import { useEffect, useState } from "react";
import { maxGate, type TaskSettings } from "@w-code/tasks";
import { Switch } from "../ui/Switch";
import { Select, SuggestInput } from "../ui/Select";
import { TextField } from "../ui/TextField";

/** The local branches of a project. Rejects when it has no Git. */
export type ReadBranches = (
  project: string,
) => Promise<{ names: string[]; base: string; paths: string[] }>;
type Props = {
  known?: Partial<Awaited<ReturnType<ReadBranches>>>;
  projectField?: React.ReactNode;
  bound?: boolean;
  value: TaskSettings["start"];
  /** What the worktree is for: each run, the steps of each run, or the one thread. */
  use: "run" | "steps" | "thread";

  change: (start: TaskSettings["start"]) => void;
};
export function useBranches(project: string, machine: string, branches: ReadBranches) {
  const [read, setRead] = useState<{
    project: string;
    machine: string;
    names?: string[];
    base?: string;
    paths?: string[];
  }>();

  useEffect(() => {
    if (!project) return;
    let live = true;
    branches(project).then(
      (info) => live && setRead({ project, machine, ...info }),
      () => live && setRead({ project, machine }),
    );
    return () => {
      live = false;
    };
    // `branches` is a new function on every render and always reads the same.
  }, [project, machine]);
  return read?.project === project && read.machine === machine ? read : undefined;
}
export function PlaceField({ known, value, use, change, projectField, bound }: Props) {
  const note = !value
    ? "Runs work in the project folder, next to your own changes."
    : known && !known.names
      ? "This project has no Git repository, so its runs cannot get a worktree."
      : use === "steps"
        ? "Each run gets a worktree on a new branch. Its steps share it."
        : use === "thread"
          ? "The first run makes a worktree on a new branch. Later runs work in it too."
          : "Each run gets a worktree on a new branch. The project’s setup actions run in it first.";
  if (projectField)
    return (
      <>
        <div className="st-pair">
          {projectField}
          <div className="st-field">
            <span className="pj-picker-label">Workspace</span>
            <Select
              label="Workspace"
              disabled={bound}
              value={value?.kind ?? "checkout"}
              shown={bound ? "Thread workspace" : undefined}
              options={
                [
                  ["worktree", "Create a new worktree"],
                  ["checkout", "Use the project checkout"],
                  ["existing", "Use a specific checkout"],
                ] as const
              }
              onChange={(kind) =>
                change(
                  kind === "checkout"
                    ? undefined
                    : kind === "existing"
                      ? { kind, path: "" }
                      : { kind, fromRemote: true },
                )
              }
            />
          </div>
        </div>
        {!bound && value?.kind === "existing" && (
          <div className="st-field">
            <span className="pj-picker-label">Checkout path</span>
            <SuggestInput
              label="Checkout path"
              placeholder="/path/to/checkout"
              value={value.path}
              suggestions={known?.paths ?? []}
              onValue={(path) => change({ ...value, path: path.replace(/^"(.*)"$/, "$1") })}
            />
          </div>
        )}
        {!bound && value?.kind === "worktree" && (
          <div className="st-field">
            <span className="pj-picker-label">Base branch</span>
            <div className="st-line">
              <SuggestInput
                label="Base branch"
                placeholder="From the open branch"
                maxLength={250}
                value={value.base ?? ""}
                suggestions={known?.names ?? []}
                onValue={(base) => change({ ...value, base })}
              />
              <span className="st-remote">
                Start from remote
                <Switch
                  size="sm"
                  label="Start from remote"
                  checked={value.fromRemote ?? false}
                  onChange={(fromRemote) => change({ ...value, fromRemote })}
                />
              </span>
            </div>
            {known && !known.names && <p className="st-note">{note}</p>}
          </div>
        )}
      </>
    );
  return (
    <div className="st-field">
      <span className="pj-picker-label">Workspace</span>
      <div className="st-pair">
        <Select
          label="Workspace"
          value={value ? "worktree" : "checkout"}
          options={
            [
              ["checkout", "Project folder"],
              ["worktree", "New worktree"],
            ] as const
          }
          onChange={(kind) => change(kind === "worktree" ? { kind } : undefined)}
        />
        {value && (
          <SuggestInput
            type="text"
            label="Base branch"
            placeholder="From the open branch"
            maxLength={250}
            value={value.kind === "worktree" ? (value.base ?? "") : ""}
            suggestions={known?.names ?? []}
            onValue={(base) => change({ kind: "worktree", ...(base && { base }) })}
          />
        )}
      </div>
      <p className="st-note">{note}</p>
    </div>
  );
}

type GateProps = { value: string; change: (gate: string) => void };
export function GateField({ value, change }: GateProps) {
  return (
    <div className="st-field">
      <label className="st-field">
        <span className="pj-picker-label">Gate script (optional)</span>
        <TextField
          code
          placeholder="npm run has-new-work"
          autoComplete="off"
          spellCheck={false}
          maxLength={maxGate}
          value={value}
          onChange={(e) => change(e.target.value)}
        />
      </label>
      <p className="st-note">
        A command that runs before each run on the schedule, in the project folder or the thread’s. The
        agent starts only if it exits with 0 within a minute.
      </p>
    </div>
  );
}
