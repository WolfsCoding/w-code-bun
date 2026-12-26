import { ArrowRightLeft, Plus } from "@w-code/icons";
import type { Thread } from "@w-code/contracts";
import { call } from "../app/api";
import type { Action, WorkbenchDialog } from "../ui/dialogs";
import "./moveThread.css";

type Surroundings = {
  thread: Thread;
  show: (dialog: WorkbenchDialog) => void;
  /** Saves what the page has not sent yet. The host moves the saved thread. */
  save: () => Promise<void>;
  addMachine: () => void;
  /** The name of this machine. */
  host: string;
  /** Asks in a menu here instead of the palette. */
  anchor?: HTMLElement;
};

/** Asks which machine a thread goes on at, and moves it there. */
export async function moveThread({ thread, show, save, addMachine, host, anchor }: Surroundings) {
  const { machines } = await call("machines", { type: "list" });
  const confirm = (id: string, label: string) =>
    show({
      title: `Move this thread to ${label}?`,
      description:
        "The conversation, commits that are not pushed, and changed and new files go there, into a worktree of its own. Ignored files, files that look like secrets, drafts and queued messages stay here. You can still read the thread here afterwards.",
      confirmLabel: "Move thread",
      async onConfirm() {
        await save();
        await call("moveThread", thread.id, id);
      },
    });
  show({
    title: "Move thread to…",
    anchor,
    menu: [
      { label: host, checked: true },
      ...machines.map(({ id, label }) => ({ label, checked: false, action: () => confirm(id, label) })),
      { label: "Add a machine…", icon: <Plus />, separatorBefore: true, action: addMachine },
    ],
    items: [
      ...machines.map(({ id, label }): Action => [label, () => confirm(id, label)]),
      ["Add a machine…", addMachine],
    ],
  });
}

/** Stands in for the composer of a thread that goes on elsewhere. */
export function MovedThread({ thread, resume }: { thread: Thread; resume: () => void }) {
  const { label, project, branch, left } = thread.movedTo!;
  return (
    <section className="moved-thread" aria-label="Moved thread">
      <ArrowRightLeft />
      <div>
        <strong>This thread moved to {label}</strong>
        <p>
          {branch ? (
            <>
              It goes on there in {project}, on the branch <code>{branch}</code>.
            </>
          ) : (
            "Only the conversation moved. The files in its folder are still here."
          )}
        </p>
        {!!left?.length && (
          <p>
            Not sent, since they may hold secrets or are repositories of their own:{" "}
            {left.slice(0, 5).map((path, i) => (
              <span key={path}>
                {i > 0 && ", "}
                <code>{path}</code>
              </span>
            ))}
            {left.length > 5 && ` and ${left.length - 5} more`}
          </p>
        )}
      </div>
      <button onClick={resume}>Continue here</button>
    </section>
  );
}
