// The row follows T3 Code's SidebarDraftBlock. See licenses/t3code.txt.
import type { DragEvent, MouseEvent } from "react";
import { SquarePen, X } from "@w-code/icons";
import type { Project, Thread } from "@w-code/contracts";
import { titleOf } from "../app/state";
import { ProjectIcon } from "../projects/ProjectIcon";

/** A thread that was never sent. */
export function DraftRow(p: {
  thread: Thread;
  project: Pick<Project, "id" | "name" | "icon">;
  current: boolean;
  open: () => void;
  discard: () => void;
  options: (e: MouseEvent) => void;
  over: (e: DragEvent) => void;
  drop: (e: DragEvent) => void;
  marker?: string;
}) {
  const { thread, project, current } = p;
  const title = titleOf(thread);
  return (
    <div
      className={"thread tb-row tb-draft" + (current ? " current" : "")}
      data-thread={thread.id}
      data-section="Draft"
      data-variant="card"
      data-drop={p.marker}
      onContextMenu={p.options}
      onDragOver={p.over}
      onDrop={p.drop}
    >
      <button
        className="tb-open"
        aria-current={current ? "page" : undefined}
        aria-label={title}
        aria-description={["Unsent draft", project.name].filter(Boolean).join(", ")}
        onClick={p.open}
      >
        <span className="row meta tb-heading">
          <span className="tb-draft-icon">
            <SquarePen aria-label="Unsent draft" />
          </span>
          <ProjectIcon project={project} />
          <span className="clip">{project.name}</span>
        </span>
        <span className="row tb-titled">
          <span className="subject tb-title clip">{title}</span>
        </span>
        {/* As tall as the card of a thread. */}
        <span className="row tb-environment" />
      </button>
      <div className="tb-tools">
        <button data-tip aria-label="Discard Draft" onClick={p.discard}>
          <X />
        </button>
      </div>
    </div>
  );
}
