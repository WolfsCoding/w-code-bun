// Port of T3 Code's ScheduledTasksSettings and PageEmptyState.
import { useState } from "react";
import {
  ArrowRight,
  CalendarClock,
  Ellipsis,
  Inbox,
  MessageSquare,
  Pencil,
  Play,
  Plus,
  Square,
  Trash2,
} from "@w-code/icons";
import type { ScheduledTask, TaskList } from "@w-code/tasks";
import { onOpened } from "@w-code/tasks/schedule";
import { onMachine } from "./taskMachines";
import type { TimeFormat } from "../app/time";
import { Button } from "../ui/Button";
import { MenuButton } from "../ui/MenuButton";
import type { MenuItem } from "../ui/popover";
import { Switch } from "../ui/Switch";
import { Row } from "../settings/Controls";
import { relativeLabel, scheduleLabel, zoneLabel, type Draft } from "./model";
import { Runs } from "./Runs";

import { examples, hints } from "./examples";

export type TaskSection = {
  machine: string;
  label: string;
  writable: boolean;
  list: TaskList;
  tasks: ScheduledTask[];
  now: number;
  format: TimeFormat;
  unavailable: boolean;
  titles: Map<string, string>;

  edit: (task: ScheduledTask) => void;
  remove: (task: ScheduledTask) => void;
  inspect: (task: ScheduledTask) => void;
  toggle: (task: ScheduledTask, enabled: boolean) => Promise<void>;
  when: (at: number) => string;
  opener: (id: string) => (() => void) | undefined;
  apply: (request: Promise<TaskList>) => Promise<void>;
};

function TaskRow({ task, page }: { task: ScheduledTask; page: TaskSection }) {
  const call = onMachine(page.machine);
  const { list, format, now, titles, edit, remove, inspect, toggle, when, opener, apply } = page;
  const [busy, setBusy] = useState(false);
  async function act(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try {
      await action();
    } finally {
      setBusy(false);
    }
  }
  const { name, schedule, next, id } = task;
  const [last] = task.runs;
  const active = task.runs.some((run) => run.outcome === "waiting" || run.outcome === "running");
  const status =
    last?.outcome === "waiting"
      ? "Queued"
      : last?.outcome === "completed"
        ? "Succeeded"
        : last?.outcome === "running"
          ? "Running"
          : last?.outcome === "failed"
            ? "Failed"
            : last && last.outcome[0].toUpperCase() + last.outcome.slice(1);
  const actions = `Actions for ${name}`;
  const items: MenuItem[] = [{ label: "Edit", icon: <Pencil />, action: () => edit(task) }];
  if (schedule.kind === "webhook")
    items.push({ label: "Deliveries", icon: <Inbox />, action: () => inspect(task) });
  else if (!onOpened(schedule) && !active)
    items.push({
      label: "Run now",
      icon: <Play />,
      action: () => act(() => apply(call("runTask", id))),
    });
  if (active)
    items.push({
      label: "Stop the run",
      icon: <Square />,
      action: () => act(() => apply(call("stopTask", id))),
    });
  items.push({
    label: "Delete",
    icon: <Trash2 />,
    separatorBefore: true,
    destructive: true,
    action: () => remove(task),
  });
  function link(thread: string) {
    const open = opener(thread);
    return (
      <button className="st-link clip" disabled={!open} onClick={open}>
        <MessageSquare />
        {titles.get(thread) || "Thread removed"}
      </button>
    );
  }
  const label =
    schedule.kind === "interval"
      ? Number.isInteger(schedule.minutes)
        ? `Every ${schedule.minutes} min`
        : `Every ${Math.round(schedule.minutes * 60)} sec`
      : scheduleLabel(
          schedule,
          schedule.kind === "once" ? Intl.DateTimeFormat().resolvedOptions().timeZone : list.zone,
          format,
        );
  return (
    <div id={"pref-task-" + page.machine + id} tabIndex={-1} className="pref-row pref-tall st-task">
      <div>
        <h3 dir="auto">{name}</h3>
        <p dir="auto" className="st-prompt">
          {task.prompt}
        </p>
        <div className="st-status">
          <span>
            {label}
            {(schedule.kind === "daily" || schedule.kind === "weekly") &&
              " " + zoneLabel(list.zone, next)}{" "}
            ·{" "}
            {!task.enabled || list.paused ? (
              "Paused"
            ) : schedule.kind === "webhook" ? (
              "Listening"
            ) : onOpened(schedule) ? (
              "Looks every minute"
            ) : next !== null ? (
              <span data-tip={when(next)}>{`Next run ${relativeLabel(next, now)}`}</span>
            ) : (
              "Not scheduled"
            )}
          </span>
          {last && (
            <span className="st-badge" data-outcome={last.outcome} data-tip={when(last.started)}>
              {status}
            </span>
          )}
          {task.thread && link(task.thread)}
          {task.createdFrom && task.createdFrom !== task.thread && (
            <span className="st-source">Scheduled by {link(task.createdFrom)}</span>
          )}
          {task.problem && <span className="st-error">{`Could not look: ${task.problem}`}</span>}
          {last?.reason && last.outcome !== "waiting" && <span className="st-error">{last.reason}</span>}
        </div>
      </div>
      <aside>
        {schedule.kind !== "manual" && (
          <Switch
            label={`Enable ${name}`}
            checked={task.enabled}
            disabled={busy || !page.writable}
            onChange={(enabled) => act(() => toggle(task, enabled))}
          />
        )}
        <MenuButton
          size="icon-sm"
          variant="ghost"
          label={actions}
          aria-label={actions}
          disabled={busy || !page.writable}
          items={items}
        >
          <Ellipsis />
        </MenuButton>
      </aside>
      {!!task.runs.length && <Runs {...{ task, when, opener, apply }} />}
    </div>
  );
}

function Pause({ page }: { page: TaskSection }) {
  const { list, apply, writable, machine } = page;
  return (
    <span id={"pref-tasks-pause" + machine} tabIndex={-1} data-tip="Pause all scheduled tasks">
      {list.paused ? "Paused" : "Pause all"}
      <Switch
        disabled={!writable}
        label="Pause all scheduled tasks"
        checked={list.paused}
        onChange={(value) => apply(onMachine(machine)("pauseTasks", value))}
      />
    </span>
  );
}
export function TaskPage({
  sections,
  create,
  loading,
  errors,
}: {
  sections: TaskSection[];
  create?: (template?: Partial<Draft>) => void;
  loading: boolean;
  errors: string[];
}) {
  const populated = sections.some((page) => page.tasks.length);
  const empty =
    !loading &&
    !!sections.length &&
    !sections.some((page) => page.list.tasks.some((task) => !task.steps));
  const single = sections.length === 1 ? sections[0] : undefined;
  return (
    <>
      <section id="pref-tasks" tabIndex={-1}>
        <div className="pref-heading">
          <h2>Scheduled tasks</h2>
          <div className="st-actions">
            {single && (single.list.paused || !empty) && <Pause page={single} />}
            <Button size="xs" variant="muted" disabled={!create} onClick={() => create?.()}>
              <Plus />
              New task
            </Button>
          </div>
        </div>
        <div className="pref-group">
          {sections.some((page) => page.unavailable) && (
            <Row
              id="task-unavailable"
              title="Task unavailable"
              description="This task was deleted or belongs to a different project. Check your project filter."
            />
          )}
          {errors.map((error) => (
            <div key={error} className="pref-row" role="status">
              {error}
            </div>
          ))}
          {loading && !populated && (
            <div className="st-loading" role="status" aria-label="Loading scheduled tasks…">
              <div />
              <div />
            </div>
          )}
          {empty ? (
            <div className="st-empty">
              <span>
                <CalendarClock />
              </span>
              <div>
                <h3>No scheduled tasks yet</h3>
                <p>
                  A task runs a prompt on a schedule, in a project checkout or a new worktree, and shows
                  up in the sidebar as a thread when it runs.
                </p>
              </div>
            </div>
          ) : !loading && !populated && sections.length ? (
            <Row
              id="tasks-none"
              title="No scheduled tasks"
              description="No tasks match this environment and project selection."
            />
          ) : (
            sections.flatMap((page) => [
              ...(!single
                ? [
                    <div key={page.machine} className="pref-row st-actions">
                      <h3>
                        {page.label} · {page.tasks.length ? "Connected" : "No scheduled tasks"}
                      </h3>
                      <Pause page={page} />
                    </div>,
                  ]
                : []),
              ...page.tasks.map((task) => (
                <TaskRow key={JSON.stringify([page.machine, task.id])} task={task} page={page} />
              )),
            ])
          )}
        </div>
      </section>
      {empty && (
        <>
          {create && (
            <section className="st-tiles">
              <h3>Start from an example</h3>
              <div>
                {examples.map(({ icon: Icon, badge, title, prompt, schedule }) => (
                  <article key={title}>
                    <div>
                      <Icon />
                      <span className="st-badge">{badge}</span>
                    </div>
                    <strong>{title}</strong>
                    <p>{prompt}</p>
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={() => create({ ...schedule, name: title, prompt })}
                    >
                      Use template <ArrowRight />
                    </Button>
                  </article>
                ))}
              </div>
            </section>
          )}
          <section className="st-tiles">
            <h3>How a run works</h3>
            <div>
              {hints.map(({ icon: Icon, title, description }) => (
                <article key={title}>
                  <strong>
                    <Icon />
                    {title}
                  </strong>
                  <p>{description}</p>
                </article>
              ))}
            </div>
          </section>
        </>
      )}
    </>
  );
}
