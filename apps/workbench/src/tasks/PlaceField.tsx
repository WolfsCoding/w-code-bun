// Follows the workspace and gate script fields of T3 Code's ScheduledTasksSettings.
import { useEffect, useState } from "react";
import { maxGate, type TaskSettings } from "@w-code/tasks";
import { t } from "../i18n";
import { Select, SuggestInput } from "../ui/Select";
import { TextField } from "../ui/TextField";

/** The local branches of a project. Rejects when it has no Git. */
export type ReadBranches = (project: string) => Promise<string[]>;
type Props = {
  project: string;
  value: TaskSettings["start"];
  /** What the worktree is for: each run, the steps of each run, or the one thread. */
  use: "run" | "steps" | "thread";
  branches: ReadBranches;
  change: (start: TaskSettings["start"]) => void;
};
export function PlaceField({ project, value, use, branches, change }: Props) {
  const [read, setRead] = useState<{ project: string; names?: string[] }>();
  const chosen = !!value;
  useEffect(() => {
    if (!chosen || !project) return;
    let live = true;
    branches(project).then(
      (names) => live && setRead({ project, names }),
      () => live && setRead({ project }),
    );
    return () => {
      live = false;
    };
    // `branches` is a new function on every render and always reads the same.
  }, [project, chosen]);
  const known = read?.project === project ? read : undefined;
  const note = !value
    ? t("Runs work in the project folder, next to your own changes.")
    : known && !known.names
      ? t("This project has no Git repository, so its runs cannot get a worktree.")
      : use === "steps"
        ? t("Each run gets a worktree on a new branch. Its steps share it.")
        : use === "thread"
          ? t("The first run makes a worktree on a new branch. Later runs work in it too.")
          : t("Each run gets a worktree on a new branch. The project’s setup actions run in it first.");
  return (
    <div className="st-field">
      <span className="pj-picker-label">{t("Workspace")}</span>
      <div className="st-pair">
        <Select
          label={t("Workspace")}
          value={value ? "worktree" : "checkout"}
          options={
            [
              ["checkout", t("Project folder")],
              ["worktree", t("New worktree")],
            ] as const
          }
          onChange={(kind) => change(kind === "worktree" ? { kind } : undefined)}
        />
        {value && (
          <SuggestInput
            type="text"
            label={t("Base branch")}
            placeholder={t("From the open branch")}
            maxLength={250}
            value={value.base ?? ""}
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
        <span className="pj-picker-label">{t("Gate script (optional)")}</span>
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
        {t(
          "A command that runs before each run on the schedule, in the project folder or the thread’s. The agent starts only if it exits with 0 within a minute.",
        )}
      </p>
    </div>
  );
}
