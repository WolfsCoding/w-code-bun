// The page follows T3 Code's ScheduledTasksSettings.
import { useEffect, useState } from "react";
import { CalendarClock, Inbox, Pencil, Play, Plus, Square, Trash2, Workflow } from "@w-code/icons";
import type { Thread } from "@w-code/contracts";
import type { ScheduledTask, TaskList, TaskRun, TaskSettings } from "@w-code/tasks";
import { onClock, onOpened } from "@w-code/tasks/schedule";
import { call, callIn } from "../app/api";
import { ConfirmDialog } from "../ui/dialogs";
import { t } from "../i18n";
import { Group, Row } from "../settings/Controls";
import { Switch } from "../ui/Switch";
import type { SettingsController } from "../settings/preferences";
import type { ProjectActions } from "../app/workspace";
import { Deliveries } from "./Deliveries";
import { needsYou, relativeLabel, runLabel, scheduleLabel, taskDefaults, whenLabel } from "./model";
import { NeedsYou } from "./NeedsYou";
import { Runs } from "./Runs";
import { TaskDialog } from "./TaskDialog";
import "./tasks.css";

const texts = {
  tasks: {
    icon: CalendarClock,
    title: () => t("Scheduled tasks"),
    pause: () => t("Pause all scheduled tasks"),
    paused: () =>
      t(
        "Nothing starts on a schedule or a webhook while this is on. Run now still works. Tasks only run while W Code is open.",
      ),
    empty: () => t("No scheduled tasks"),
    about: () =>
      t("A task sends a prompt to a new thread, or on to the same one, at the times you choose."),
    addOne: () => t("Add a task"),
    hint: () => t("A prompt, the project it runs in, and when. Runs show in the sidebar as threads."),
    add: () => t("Add task"),
    remove: () => t("Remove task"),
  },
  workflows: {
    icon: Workflow,
    title: () => t("Workflows"),
    pause: () => t("Pause all schedules"),
    paused: () =>
      t(
        "Nothing starts on a schedule or a webhook while this is on, scheduled tasks included. Run now still works. Tasks only run while W Code is open.",
      ),
    empty: () => t("No workflows"),
    about: () => t("A workflow gives several agents a prompt each, one after the other."),
    addOne: () => t("Add a workflow"),
    hint: () =>
      t("Up to 10 steps, each with its own agent. A step can use what the steps before it answered."),
    add: () => t("Add workflow"),
    remove: () => t("Remove workflow"),
  },
};

type Props = {
  /** Shows the tasks with several steps instead of those with one. */
  workflows?: boolean;
  controller: SettingsController;
  projects: ProjectActions;
  threads: Thread[];
  /** Changes whenever the host's tasks or their runs changed. */
  version: number;
  /** Shows a thread that a run created. */
  open: (thread: string) => void;
};
export function ScheduledTasks(props: Props) {
  const { workflows = false, controller, projects, threads, version, open } = props;
  const text = texts[workflows ? "workflows" : "tasks"];
  const [list, setList] = useState<TaskList>();
  const [failure, setFailure] = useState("");
  const [editing, edit] = useState<{ task?: ScheduledTask }>();
  const [removing, confirm] = useState<ScheduledTask>();
  const [inbox, inspect] = useState<ScheduledTask>();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    let live = true;
    call("tasks").then(
      (next) => live && show(next),
      (error) => live && setFailure(t(error.message)),
    );
    return () => {
      live = false;
    };
  }, [version]);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);
  function show(next: TaskList) {
    setList(next);
    setNow(Date.now());
  }
  /** Shows what the host answers, or why it refused. */
  async function apply(request: Promise<TaskList>) {
    setFailure("");
    try {
      show(await request);
    } catch (error) {
      setFailure(error instanceof Error ? t(error.message) : String(error));
    }
  }
  const format = controller.preferences.timeFormat;
  const names = new Map([...projects.list, ...projects.archived].map((item) => [item.id, item.name]));
  const titles = new Map(threads.map((thread) => [thread.id, thread.title]));
  const settings = ({ id: _, next: __, problem: ___, runs: ____, ...task }: ScheduledTask) =>
    task satisfies TaskSettings;
  if (!list) return failure ? <p role="alert">{failure}</p> : null;
  const { paused, zone } = list;
  const tasks = list.tasks.filter((task) => (task.steps !== undefined) === workflows);
  function status(task: ScheduledTask) {
    const [last] = task.runs;
    const { kind } = task.schedule;
    const next =
      kind === "manual"
        ? t("Runs when you start it")
        : !task.enabled
          ? t("Off")
          : task.next === null && onClock(task.schedule)
            ? t("No run left")
            : paused
              ? t("Paused")
              : task.problem
                ? t("Could not look: {problem}", { problem: t(task.problem) })
                : task.next !== null
                  ? t("Next run {when} ({relative})", {
                      when: whenLabel(task.next, zone, format),
                      relative: relativeLabel(task.next, now),
                    })
                  : kind === "webhook"
                    ? t("Runs when its URL gets a request")
                    : t("Looks every minute");
    if (!last) return next;
    const relative = relativeLabel(last.started, now);
    return next + " · " + t("Last run {relative}: {outcome}", { relative, outcome: runLabel(last) });
  }
  function under(task: ScheduledTask) {
    const place = task.start && !task.thread ? " · " + t("New worktree") : "";
    if (task.steps) return " · " + t("{n} steps", { n: task.steps.length + 1 }) + place;
    if (task.thread === undefined) return place;
    if (!task.thread) return " · " + t("Continues its first thread") + place;
    const title = titles.get(task.thread) ?? t("a thread");
    return (
      " · " + (task.fresh ? t("Posts in “{title}”", { title }) : t("Continues “{title}”", { title }))
    );
  }
  const when = (time: number) => whenLabel(time, zone, format);
  const active = ({ outcome }: TaskRun) => outcome === "running" || outcome === "waiting";
  const opener = (thread: string) => (titles.has(thread) ? () => open(thread) : undefined);
  return (
    <>
      {failure && <p role="alert">{failure}</p>}
      <NeedsYou items={needsYou(tasks)} {...{ when, apply }} />
      <Group title={text.title()} hideTitle>
        <Row
          id={workflows ? "workflows-pause" : "tasks-pause"}
          title={text.pause()}
          description={text.paused()}
        >
          <Switch
            label={text.pause()}
            checked={paused}
            onChange={(value) => apply(call("pauseTasks", value))}
          />
        </Row>
        {tasks.map((task) => (
          <div key={task.id} id={"pref-task-" + task.id} tabIndex={-1} className="pref-row pref-tall">
            <div>
              <h3>{task.name}</h3>
              <p>
                {scheduleLabel(task.schedule, zone, format)} ·{" "}
                {names.get(task.project) ?? t("Removed project")}
                {under(task)}
              </p>
              <p className="st-status">{status(task)}</p>
            </div>
            <div className="pref-control pj-controls">
              {task.schedule.kind !== "manual" && (
                <Switch
                  label={t("Run {name} on its schedule", { name: task.name })}
                  checked={task.enabled}
                  onChange={(enabled) =>
                    apply(call("saveTask", { ...settings(task), enabled }, task.id))
                  }
                />
              )}
              {task.runs.some(active) ? (
                <button
                  data-tip={t("Stop the run")}
                  aria-label={t("Stop {name}", { name: task.name })}
                  onClick={() => apply(call("stopTask", task.id))}
                >
                  <Square />
                </button>
              ) : (
                task.schedule.kind !== "webhook" &&
                !onOpened(task.schedule) && (
                  <button
                    data-tip={t("Run now")}
                    aria-label={t("Run {name} now", { name: task.name })}
                    onClick={() => apply(call("runTask", task.id))}
                  >
                    <Play />
                  </button>
                )
              )}
              {task.schedule.kind === "webhook" && (
                <button
                  data-tip={t("Requests")}
                  aria-label={t("Requests to {name}", { name: task.name })}
                  onClick={() => inspect(task)}
                >
                  <Inbox />
                </button>
              )}
              <button
                data-tip
                aria-label={t("Edit {name}", { name: task.name })}
                onClick={() => edit({ task })}
              >
                <Pencil />
              </button>
              <button
                data-tip
                aria-label={t("Remove {name}", { name: task.name })}
                onClick={() => confirm(task)}
              >
                <Trash2 />
              </button>
            </div>
            {task.runs.length > 0 && <Runs task={task} {...{ when, opener, apply }} />}
          </div>
        ))}
        {tasks.length === 0 && (
          <div className="pref-empty">
            <text.icon />
            <h3>{text.empty()}</h3>
            <p>{text.about()}</p>
          </div>
        )}
        <Row id={workflows ? "workflows" : "tasks"} title={text.addOne()} description={text.hint()}>
          <button className="pref-action" disabled={!projects.list.length} onClick={() => edit({})}>
            <Plus />
            {text.add()}
          </button>
        </Row>
      </Group>
      {editing && (
        <TaskDialog
          task={editing.task && settings(editing.task)}
          workflow={workflows}
          projects={[
            ...projects.list.map((item) => [item.id, item.name] as const),
            ...projects.archived.map(
              (item) => [item.id, t("{name} (archived)", { name: item.name })] as const,
            ),
          ]}
          threads={threads}
          branches={async (project) => {
            const { root } = [...projects.list, ...projects.archived].find(({ id }) => id === project)!;
            return (await callIn(root, "branches")).local.map(({ name }) => name);
          }}
          defaults={(project) =>
            taskDefaults(project, controller.preferencesOf(project), threads[0] ?? { provider: "codex" })
          }
          zone={zone}
          format={format}
          webhook={
            editing.task?.schedule.kind === "webhook"
              ? (replace) => call("taskWebhook", editing.task!.id, replace)
              : undefined
          }
          save={async (task, secret) => show(await call("saveTask", task, editing.task?.id, secret))}
          close={() => edit(undefined)}
        />
      )}
      {inbox && (
        <Deliveries
          task={inbox}
          version={version}
          {...{ when, opener }}
          close={() => inspect(undefined)}
        />
      )}
      {removing && (
        <ConfirmDialog
          close={() => confirm(undefined)}
          dialog={{
            title: t("Remove “{name}”?", { name: removing.name }),
            description: t(
              "It stops running and its list of runs is removed. The threads it created stay.",
            ),
            confirmLabel: text.remove(),
            destructive: true,
            onConfirm: () => apply(call("removeTask", removing.id)),
          }}
        />
      )}
    </>
  );
}
