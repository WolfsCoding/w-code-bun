// Follows T3 Code's RecentThreadSwitcher.tsx.
import { useLayoutEffect, useRef, useState } from "react";
import type { Project, Thread } from "../../../packages/protocol";
import { commandOf } from "../../../packages/preferences/keys";
import { age } from "../app/state";
import { Logo } from "../chat/Controls";
import { ProjectIcon } from "../projects/ProjectIcon";
import { activityLabel } from "../threadbar/model";
import { statuses } from "../threadbar/ThreadRow";
import { chosen, openSwitcher, stepSwitcher, type recentThreads, type Switcher } from "./recentThreads";
import "./recentThreads.css";

type Props = {
  recent: () => ReturnType<typeof recentThreads>;
  threads: Thread[];
  projects: Project[];
  status: Record<string, string>;
  /** The thread on screen. Absent while a page covers it. */
  current?: string;
  select: (id: string) => void;
};

/** With a Ctrl shortcut, a tap switches threads and a hold shows the list. */
export function RecentThreadSwitcher(props: Props) {
  const [open, setOpen] = useState<Switcher>();
  const latest = useRef({ ...props, open });
  latest.current = { ...props, open };
  const change = (next: Switcher | undefined) => {
    latest.current.open = next;
    setOpen(next);
  };
  function choose(at?: number) {
    const { open, threads, select } = latest.current;
    const id = open && chosen(open, at);
    change(undefined);
    // It may have been deleted while the list was open.
    if (threads.some((t) => t.id === id)) select(id!);
  }
  // In a layout effect of a child, it hears a key before the workbench and the sidebar do.
  useLayoutEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    function down(e: KeyboardEvent) {
      const command = commandOf(e);
      const by = command === "recentThread" ? 1 : command === "previousRecentThread" ? -1 : undefined;
      const { open, recent, current } = latest.current;
      if (!open && (!by || document.querySelector("dialog:modal, .overlay"))) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (open) {
        // Without Ctrl its release was missed, such as over another window.
        if (e.key === "Escape") change(undefined);
        else if (!e.ctrlKey || e.key === "Enter") choose();
        else if (by) change(stepSwitcher(open, by));
        else if (e.key === "Tab") change(stepSwitcher(open, e.shiftKey ? -1 : 1));
        return;
      }
      const list = recent();
      change(openSwitcher(list, list.threads[0]?.id !== current, by!));
      // Only Ctrl is held for the list. Any other shortcut switches at once.
      if (!e.ctrlKey) return choose();
      clearTimeout(timer);
      timer = setTimeout(() => {
        const { open } = latest.current;
        if (open) change({ ...open, shown: true });
      }, 200);
    }
    const up = (e: KeyboardEvent) => {
      if (e.key === "Control" && latest.current.open) choose();
    };
    const cancel = () => change(undefined);
    const pressed = () => {
      if (latest.current.open && !latest.current.open.shown) cancel();
    };
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up, true);
    window.addEventListener("blur", cancel);
    window.addEventListener("pointerdown", pressed, true);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", up, true);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("pointerdown", pressed, true);
    };
  }, []);

  const rows = open?.shown
    ? open.order.flatMap((id, at) => {
        const thread = props.threads.find((t) => t.id === id);
        if (!thread) return [];
        const project = props.projects.find((p) => p.id === thread.project);
        const label = activityLabel(thread, props.status[id] ?? "");
        return [{ thread, at, project, label, current: at === 0 && !open.covered } as const];
      })
    : [];
  const at = rows.find((row) => row.at === open?.at);
  return (
    <>
      {/* The focus stays where it was, so the row is read out here. */}
      <div className="chat-announcer" aria-live="polite">
        {at &&
          [at.thread.title, at.project?.name, at.label, at.current && "current"]
            .filter(Boolean)
            .join(", ")}
      </div>
      {rows.length > 0 && (
        <div
          className="recent-threads"
          onPointerDown={(e) => {
            e.preventDefault();
            if (e.target === e.currentTarget) change(undefined);
          }}
        >
          <dialog open className="wc-modal wc-palette" aria-labelledby="recent-threads">
            <h2 id="recent-threads">Recent threads</h2>
            <div className="wc-results scroll" role="listbox" aria-labelledby="recent-threads">
              {rows.map(({ thread, at, project, label, current }) => {
                const Status = label && statuses[label];
                return (
                  <div
                    key={thread.id}
                    role="option"
                    aria-selected={at === open!.at}
                    ref={(node) => {
                      if (at === open!.at) node?.scrollIntoView({ block: "nearest" });
                    }}
                    onClick={() => choose(at)}
                  >
                    {project && <ProjectIcon project={project} />}
                    <span className="clip">{thread.title}</span>
                    <small className="clip">{project?.name}</small>
                    <Logo id={thread.provider} />
                    <span className="tb-time" data-status={label || undefined}>
                      {Status ? <Status /> : null}
                      {label || (current ? "Current" : age(thread.updated))}
                    </span>
                  </div>
                );
              })}
            </div>
            <div className="wc-command-help">
              <span>
                <kbd>Ctrl</kbd>Release to open
              </span>
              <span>
                <kbd>Esc</kbd>Cancel
              </span>
            </div>
          </dialog>
        </div>
      )}
    </>
  );
}
