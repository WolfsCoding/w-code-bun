// The page follows T3 Code's ScheduledTasksSettings.
import { useEffect, useState } from "react";
import { CalendarClock, ChevronRight, Pencil, Play, Plus, Trash2 } from "lucide-react";
import type { Info, Thread } from "../../../packages/protocol";
import type { ScheduledTask, TaskList, TaskSettings } from "../../../packages/tasks";
import { call } from "../api";
import { ConfirmDialog } from "../dialogs";
import { Group, Row, Switch } from "../settings/Controls";
import type { SettingsController } from "../settings/preferences";
import type { ProjectActions } from "../workspace";
import { relativeLabel, runLabel, scheduleLabel, taskDefaults, whenLabel } from "./model";
import { TaskDialog } from "./TaskDialog";
import "./tasks.css";

type Props = {
  controller: SettingsController;
  projects: ProjectActions;
  providers: Info["providers"];
  threads: Thread[];
  /** Changes whenever the host's tasks or their runs changed. */
  version: number;
  /** Shows a thread that a run created. */
  open: (thread: string) => void;
};
export function ScheduledTasks({ controller, projects, providers, threads, version, open }: Props) {
  const [list, setList] = useState<TaskList>();
  const [failure, setFailure] = useState("");
  const [editing, edit] = useState<{ task?: ScheduledTask }>();
  const [removing, confirm] = useState<ScheduledTask>();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    let live = true;
    call("tasks").then(
      (next) => live && show(next),
      (error) => live && setFailure(error.message),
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
      setFailure(error instanceof Error ? error.message : String(error));
    }
  }
  const format = controller.preferences.timeFormat;
  const names = new Map([...projects.list, ...projects.archived].map((item) => [item.id, item.name]));
  const titles = new Map(threads.map((thread) => [thread.id, thread.title]));
  const settings = ({ id: _, next: __, runs: ___, ...task }: ScheduledTask): TaskSettings => task;
  if (!list) return failure ? <p role="alert">{failure}</p> : null;
  const { paused, zone, tasks } = list;
  function status(task: ScheduledTask) {
    const [last] = task.runs;
    const next = !task.enabled
      ? "Off"
      : task.next === null && task.schedule.kind !== "webhook"
        ? "No run left"
        : paused
          ? "Paused"
          : task.next === null
            ? "Runs when its URL gets a request"
            : `Next run ${whenLabel(task.next, zone, format)} (${relativeLabel(task.next, now)})`;
    return last ? `${next} · Last run ${relativeLabel(last.started, now)}: ${runLabel(last)}` : next;
  }
  return (
    <>
      {failure && <p role="alert">{failure}</p>}
      <Group title="Scheduled tasks" hideTitle>
        <Row
          id="tasks-pause"
          title="Pause all scheduled tasks"
          description="Nothing starts on a schedule or a webhook while this is on. Run now still works. Tasks only run while W Code is open."
        >
          <Switch
            title="Pause all scheduled tasks"
            value={paused}
            update={(value) => apply(call("pauseTasks", value))}
          />
        </Row>
        {tasks.map((task) => (
          <div key={task.id} id={"pref-task-" + task.id} tabIndex={-1} className="pref-row pref-tall">
            <div>
              <h3>{task.name}</h3>
              <p>
                {scheduleLabel(task.schedule, zone, format)} ·{" "}
                {names.get(task.project) ?? "Removed project"}
                {task.thread !== undefined &&
                  " · Continues " +
                    (task.thread
                      ? "“" + (titles.get(task.thread) ?? "a thread") + "”"
                      : "its first thread")}
              </p>
              <p className="st-status">{status(task)}</p>
            </div>
            <div className="pref-control pj-controls">
              <Switch
                title={"Run " + task.name + " on its schedule"}
                value={task.enabled}
                update={(enabled) => apply(call("saveTask", { ...settings(task), enabled }, task.id))}
              />
              {task.schedule.kind !== "webhook" && (
                <button
                  data-tip="Run now"
                  aria-label={"Run " + task.name + " now"}
                  onClick={() => apply(call("runTask", task.id))}
                >
                  <Play />
                </button>
              )}
              <button data-tip aria-label={"Edit " + task.name} onClick={() => edit({ task })}>
                <Pencil />
              </button>
              <button data-tip aria-label={"Remove " + task.name} onClick={() => confirm(task)}>
                <Trash2 />
              </button>
            </div>
            {task.runs.length > 0 && (
              <details className="pref-licenses st-runs">
                <summary>
                  <ChevronRight />
                  Recent runs
                </summary>
                <ul aria-label={"Recent runs of " + task.name}>
                  {task.runs.map((run) => (
                    <li key={run.id} data-outcome={run.outcome}>
                      <span>{whenLabel(run.started, zone, format)}</span>
                      <span className="st-outcome">
                        {run.slot === undefined && (run.webhook ? "On webhook. " : "Run by hand. ")}
                        {runLabel(run)}
                      </span>
                      {"thread" in run &&
                        (titles.has(run.thread) ? (
                          <button className="pref-action" onClick={() => open(run.thread)}>
                            Open thread
                          </button>
                        ) : (
                          <span className="st-gone">Thread removed</span>
                        ))}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        ))}
        {tasks.length === 0 && (
          <div className="pref-empty">
            <CalendarClock />
            <h3>No scheduled tasks</h3>
            <p>A task sends a prompt to a new thread, or on to the same one, at the times you choose.</p>
          </div>
        )}
        <Row
          id="tasks"
          title="Add a task"
          description="A prompt, the project it runs in, and when. Runs show in the sidebar as threads."
        >
          <button className="pref-action" disabled={!projects.list.length} onClick={() => edit({})}>
            <Plus />
            Add task
          </button>
        </Row>
      </Group>
      {editing && (
        <TaskDialog
          task={editing.task && settings(editing.task)}
          projects={[
            ...projects.list.map((item) => [item.id, item.name] as const),
            ...projects.archived.map((item) => [item.id, item.name + " (archived)"] as const),
          ]}
          providers={providers}
          threads={threads}
          defaults={(project) =>
            taskDefaults(project, controller.preferencesOf(project), threads[0]?.provider ?? "codex")
          }
          zone={zone}
          format={format}
          webhook={
            editing.task?.schedule.kind === "webhook"
              ? (replace) => call("taskWebhook", editing.task!.id, replace)
              : undefined
          }
          save={async (task) => {
            const next = await (editing.task
              ? call("saveTask", task, editing.task.id)
              : call("saveTask", task));
            show(next);
          }}
          close={() => edit(undefined)}
        />
      )}
      {removing && (
        <ConfirmDialog
          close={() => confirm(undefined)}
          dialog={{
            title: `Remove “${removing.name}”?`,
            description:
              "It stops running and its list of runs is removed. The threads it created stay.",
            confirmLabel: "Remove task",
            destructive: true,
            onConfirm: () => apply(call("removeTask", removing.id)),
          }}
        />
      )}
    </>
  );
}
