import { useRef, useState, type DragEvent } from "react";
import { Plus, SquarePen, Trash2 } from "lucide-react";
import type { Thread, Todo } from "../../../packages/protocol";
import type { Confirmation } from "../ui/dialogs";
import { ActionMenu, type MenuItem } from "../ui/popover";
import type { TimeFormat } from "../app/time";
import { statusIcons } from "./icons";
import { agentOf, edited, moved, needsYou, promptOf, statuses, titleOf, type Status } from "./model";
import { TodoCard } from "./TodoCard";
import { TodoDetails } from "./TodoDetails";
import "./todos.css";

const DONE_SHOWN = 5;
const lanes = ["open", "blocked", "review", "done"] as const;
const hints = {
  open: "Add a todo above and it lines up here.",
  blocked: "Drop a todo here when it has to wait for something.",
  review: "Drop finished work here until you have checked it.",
  done: "Nothing done yet.",
};
type Target = { status: Status; before?: string };

export function TodosPage({
  project,
  todos,
  threads,
  busy,
  timeFormat,
  change,
  startThread,
  openThread,
  confirm,
}: {
  /** The project's name. */
  project: string;
  todos: Todo[];
  threads: Thread[];
  /** What each running thread is doing, by thread id. */
  busy: Record<string, string>;
  timeFormat?: TimeFormat;
  change: (update: (todos: Todo[]) => Todo[]) => void;
  /** Starts a thread with this title and message, and returns its id. */
  startThread: (title: string, draft: string) => string | undefined;
  openThread: (id: string) => void;
  confirm: (dialog: Confirmation) => void;
}) {
  const [title, setTitle] = useState("");
  const [open, setOpen] = useState<string>();
  const [onlyAsking, setOnlyAsking] = useState(false);
  const [allDone, setAllDone] = useState(false);
  const [dragged, setDragged] = useState<string>();
  const [target, setTarget] = useState<Target>();
  const [menu, setMenu] = useState<{ x: number; y: number; id: string }>();
  const board = useRef<HTMLDivElement>(null);

  const threadOf = (todo: Todo) => threads.find((thread) => thread.id === todo.thread);
  const agent = (todo: Todo) => {
    const thread = threadOf(todo);
    return thread && agentOf(thread, busy[thread.id]);
  };
  const listed = (status: Status) => todos.filter((todo) => todo.status === status);
  const asking = todos.filter((todo) => needsYou(todo, agent(todo))).length;
  const details = todos.find((todo) => todo.id === open);
  const doing = listed("doing");
  const upNext = listed("open")[0];

  function move(id: string, status: Status, before?: string) {
    const todo = todos.find((item) => item.id === id);
    change((all) => moved(all, id, status, before));
    // The details ask what a blocked todo waits for.
    if (status === "blocked" && todo?.status !== "blocked") setOpen(id);
  }
  function begin(todo: Todo) {
    const thread = startThread(titleOf(todo), promptOf(todo));
    if (!thread) return;
    change((all) => {
      const linked = edited(all, todo.id, { thread });
      return todo.status === "doing" ? linked : moved(linked, todo.id, "doing");
    });
  }
  const remove = (todo: Todo) =>
    confirm({
      title: "Delete todo?",
      description: titleOf(todo),
      confirmLabel: "Delete",
      destructive: true,
      onConfirm: () => change((all) => all.filter(({ id }) => id !== todo.id)),
    });
  function closeDetails() {
    setOpen(undefined);
    board.current?.querySelector<HTMLElement>(`[data-todo="${open}"] .todo-title`)?.focus();
  }
  function add() {
    const text = title.trim();
    if (!text) return;
    change((all) => [
      ...all,
      { id: crypto.randomUUID(), title: text, status: "open", createdAt: Date.now() },
    ]);
    setTitle("");
  }

  function dropZone(find: (e: DragEvent<HTMLElement>) => Target) {
    const at = (e: DragEvent<HTMLElement>, then: (target: Target) => void) => {
      if (!dragged) return;
      e.preventDefault();
      e.stopPropagation();
      then(find(e));
    };
    return {
      onDragOver: (e: DragEvent<HTMLElement>) =>
        at(e, (next) => {
          if (next.status !== target?.status || next.before !== target.before) setTarget(next);
        }),
      onDrop: (e: DragEvent<HTMLElement>) =>
        at(e, ({ status, before }) => {
          move(dragged!, status, before);
          setDragged(undefined);
          setTarget(undefined);
        }),
    };
  }
  function card(todo: Todo, index: number, list: Todo[]) {
    const { id, status } = todo;
    return (
      <TodoCard
        key={id}
        {...{ todo, timeFormat }}
        agent={agent(todo)}
        current={open === id}
        marked={!!target?.before && target.before === id && dragged !== id}
        open={() => (open === id ? setOpen(undefined) : setOpen(id))}
        move={(next) => move(id, next)}
        edit={(patch) => change((all) => edited(all, id, patch))}
        startThread={() => begin(todo)}
        openThread={() => openThread(todo.thread!)}
        menu={(e) => {
          e.preventDefault();
          const box = e.currentTarget.getBoundingClientRect();
          // The menu key reports no pointer position.
          const pointer = e.clientX || e.clientY;
          setMenu({ x: pointer ? e.clientX : box.left + 24, y: pointer ? e.clientY : box.top + 24, id });
        }}
        drag={(e) => {
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", titleOf(todo));
          setDragged(id);
        }}
        drop={dropZone((e) => {
          const box = e.currentTarget.getBoundingClientRect();
          const beside = box.width < e.currentTarget.parentElement!.clientWidth / 1.5;
          const after = beside
            ? e.clientX > box.left + box.width / 2
            : e.clientY > box.top + box.height / 2;
          return { status, before: after ? list[index + 1]?.id : id };
        })}
      />
    );
  }
  function heading(status: Status, count: number) {
    const Icon = statusIcons[status];
    return (
      <h2 data-status={status}>
        <Icon />
        {statuses[status]}
        {count > 0 && <small>{count}</small>}
      </h2>
    );
  }
  const zone = (status: Status) => ({
    "aria-label": statuses[status],
    "data-over": (target?.status === status && !target.before) || undefined,
    ...dropZone(() => ({ status })),
  });

  function menuItems(id: string): MenuItem[] {
    const todo = todos.find((item) => item.id === id);
    if (!todo) return [];
    const same = listed(todo.status);
    return [
      ...(Object.entries(statuses) as [Status, string][]).map(([status, label]) => ({
        label,
        checked: status === todo.status,
        action: () => status !== todo.status && move(id, status),
      })),
      {
        label: "Move to top",
        separatorBefore: true,
        disabled: same[0] === todo,
        action: () => move(id, todo.status, same[0].id),
      },
      {
        label: threadOf(todo) ? "Open thread" : "Start a thread",
        icon: <SquarePen />,
        separatorBefore: true,
        action: () => (threadOf(todo) ? openThread(todo.thread!) : begin(todo)),
      },
      { label: "Delete", icon: <Trash2 />, destructive: true, action: () => remove(todo) },
    ];
  }

  return (
    <section className="todos-page pane fill" aria-label="Todos">
      <div className="todo-header">
        <strong>Todos</strong>
        <form
          className="fill"
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <Plus />
          <input
            autoFocus
            type="text"
            aria-label="New todo"
            placeholder={"Add a todo for " + project}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
          {title.trim() && <button className="primary">Add</button>}
        </form>
        {asking > 0 && (
          <button
            className="todo-asking"
            data-tip="Highlight them"
            aria-pressed={onlyAsking}
            onClick={() => setOnlyAsking(!onlyAsking)}
          >
            {asking === 1 ? "1 needs you" : asking + " need you"}
          </button>
        )}
      </div>
      <div className="todo-body">
        <div
          ref={board}
          className="todo-board scroll"
          data-highlight={(onlyAsking && asking > 0) || undefined}
          onDragEnd={() => {
            setDragged(undefined);
            setTarget(undefined);
          }}
        >
          <section className="todo-stage" {...zone("doing")}>
            {heading("doing", doing.length)}
            {doing.length ? (
              <ul>{doing.map(card)}</ul>
            ) : (
              <div className="todo-idle">
                <p>
                  {upNext
                    ? "Nothing in progress. Drag a todo here, or start with the first one."
                    : "Nothing in progress. Add a todo above to get going."}
                </p>
                {upNext && (
                  <button className="primary" onClick={() => move(upNext.id, "doing")}>
                    <span className="clip">Start “{titleOf(upNext)}”</span>
                  </button>
                )}
              </div>
            )}
          </section>
          <div className="todo-lanes">
            {lanes.map((status) => {
              const all = listed(status);
              const shown = status === "done" && !allDone ? all.slice(0, DONE_SHOWN) : all;
              return (
                <section key={status} className="todo-lane" {...zone(status)}>
                  {heading(status, all.length)}
                  {all.length ? <ul>{shown.map(card)}</ul> : <p>{hints[status]}</p>}
                  {status === "done" && all.length > 0 && (
                    <div className="todo-more row">
                      {all.length > DONE_SHOWN && (
                        <button onClick={() => setAllDone(!allDone)}>
                          {allDone ? "Show fewer" : "Show all " + all.length}
                        </button>
                      )}
                      <button
                        onClick={() =>
                          confirm({
                            title: "Delete done todos?",
                            description:
                              all.length === 1 ? titleOf(all[0]) : all.length + " todos in " + project,
                            confirmLabel: "Delete",
                            destructive: true,
                            onConfirm: () =>
                              change((list) => list.filter((todo) => todo.status !== "done")),
                          })
                        }
                      >
                        Clear done
                      </button>
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        </div>
        {details && (
          <TodoDetails
            key={details.id}
            todo={details}
            agent={agent(details)}
            timeFormat={timeFormat}
            edit={(patch) => change((all) => edited(all, details.id, patch))}
            move={(status) => move(details.id, status)}
            startThread={() => begin(details)}
            openThread={() => openThread(details.thread!)}
            remove={() => remove(details)}
            close={closeDetails}
          />
        )}
      </div>
      {menu && (
        <ActionMenu
          anchor={menu}
          label="Todo options"
          items={menuItems(menu.id)}
          onClose={() => setMenu(undefined)}
        />
      )}
    </section>
  );
}
