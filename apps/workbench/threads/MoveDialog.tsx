// Follows T3 Code's ThreadWorkspaceDialog.
import { useId, useState } from "react";
import type { Project, Thread } from "../../../packages/protocol";
import { Modal } from "../ui/dialogs";

export function MoveDialog({
  thread,
  to,
  folder,
  projects,
  scratch,
  move,
  close,
}: {
  thread: Thread;
  /** The project that is chosen at first. */
  to?: string;
  /** Where the thread works now. */
  folder: string;
  projects: Project[];
  scratch?: string;
  move: (project: Project) => void;
  close: () => void;
}) {
  const descriptionId = useId();
  const [search, setSearch] = useState("");
  const [picked, pick] = useState(to);
  const term = search.trim().toLowerCase();
  const label = (project: Project) => (project.id === scratch ? "No project" : project.name);
  // A thread in a worktree can also go to the folder of its own project.
  const choices = projects
    .filter((project) => project.id !== thread.project || (thread.worktree && project.id !== scratch))
    .filter(
      (project) =>
        label(project).toLowerCase().includes(term) ||
        (project.id !== scratch && project.root.toLowerCase().includes(term)),
    )
    .sort((a, b) => Number(a.id === scratch) - Number(b.id === scratch));
  const target = choices.find((project) => project.id === picked);
  return (
    <Modal
      label="Move thread to project"
      className="wc-confirm th-group"
      descriptionId={descriptionId}
      close={close}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!target) return;
          move(target);
          close();
        }}
      >
        <div className="wc-confirm-copy">
          <h2>Move thread to project</h2>
          <p id={descriptionId}>
            The conversation stays with the thread. Files stay in their current folder.
          </p>
        </div>
        <div className="th-group-body">
          <input
            data-initial-focus
            type="text"
            role="searchbox"
            aria-label="Search projects"
            placeholder="Search projects"
            autoComplete="off"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <p className="th-move-from">
            Current folder
            <code>{folder}</code>
          </p>
          <div className="th-move-list scroll" role="radiogroup" aria-label="Destination project">
            {choices.map((project) => (
              <label key={project.id}>
                <input
                  type="radio"
                  name="destination"
                  checked={project.id === picked}
                  onChange={() => pick(project.id)}
                />
                <span>
                  {label(project)}
                  {project.id !== scratch && <code>{project.root}</code>}
                </span>
              </label>
            ))}
            {!choices.length && <p role="status">No matching projects.</p>}
          </div>
        </div>
        <div className="wc-confirm-actions">
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="wc-primary" disabled={!target}>
            Move thread
          </button>
        </div>
      </form>
    </Modal>
  );
}
