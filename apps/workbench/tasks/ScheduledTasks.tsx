// The page follows T3 Code's ScheduledTasksSettings.
import { useEffect, useState } from "react";
import { CalendarClock, ChevronRight, Pencil, Play, Plus, Trash2 } from "lucide-react";
import { t } from "../i18n";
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
  const known = new Set(threads.map((thread) => thread.id));
  const settings = ({ id: _, next: __, runs: ___, ...task }: ScheduledTask): TaskSettings => task;
  if (!list) return failure ? <p role="alert">{failure}</p> : null;
  const { paused, zone, tasks } = list;
  function status(task: ScheduledTask) {
    const [last] = task.runs;
    const next = !task.enabled
      ? t("Off")
      : task.next === null
        ? t("No run left")
        : paused
          ? t("Paused")
          : t("Next run {when} ({relative})", {
              when: whenLabel(task.next, zone, format),
              relative: relativeLabel(task.next, now),
            });
    if (!last) return next;
    const relative = relativeLabel(last.started, now);
    return next + " · " + t("Last run {relative}: {outcome}", { relative, outcome: runLabel(last) });
  }
  return (
    <>
      {failure && <p role="alert">{failure}</p>}
      <Group title={t("Scheduled tasks")} hideTitle>
        <Row
          id="tasks-pause"
          title={t("Pause all scheduled tasks")}
          description={t(
            "Nothing starts on a schedule while this is on. Run now still works. Tasks only run while W Code is open.",
          )}
        >
          <Switch
            title={t("Pause all scheduled tasks")}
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
                {names.get(task.project) ?? t("Removed project")}
              </p>
              <p className="st-status">{status(task)}</p>
            </div>
            <div className="pref-control pj-controls">
              <Switch
                title={t("Run {name} on its schedule", { name: task.name })}
                value={task.enabled}
                update={(enabled) => apply(call("saveTask", { ...settings(task), enabled }, task.id))}
              />
              <button
                data-tip={t("Run now")}
                aria-label={t("Run {name} now", { name: task.name })}
                onClick={() => apply(call("runTask", task.id))}
              >
                <Play />
              </button>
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
            {task.runs.length > 0 && (
              <details className="pref-licenses st-runs">
                <summary>
                  <ChevronRight />
                  {t("Recent runs")}
                </summary>
                <ul aria-label={t("Recent runs of {name}", { name: task.name })}>
                  {task.runs.map((run) => (
                    <li key={run.id} data-outcome={run.outcome}>
                      <span>{whenLabel(run.started, zone, format)}</span>
                      <span className="st-outcome">
                        {run.slot === undefined && t("Run by hand.") + " "}
                        {runLabel(run)}
                      </span>
                      {run.outcome !== "skipped" &&
                        (known.has(run.thread) ? (
                          <button className="pref-action" onClick={() => open(run.thread)}>
                            {t("Open thread")}
                          </button>
                        ) : (
                          <span className="st-gone">{t("Thread removed")}</span>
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
            <h3>{t("No scheduled tasks")}</h3>
            <p>{t("A task sends a prompt to a new thread at the times you choose.")}</p>
          </div>
        )}
        <Row
          id="tasks"
          title={t("Add a task")}
          description={t(
            "A prompt, the project it runs in, and when. Each run shows in the sidebar as its own thread.",
          )}
        >
          <button className="pref-action" disabled={!projects.list.length} onClick={() => edit({})}>
            <Plus />
            {t("Add task")}
          </button>
        </Row>
      </Group>
      {editing && (
        <TaskDialog
          task={editing.task && settings(editing.task)}
          projects={[
            ...projects.list.map((item) => [item.id, item.name] as const),
            ...projects.archived.map(
              (item) => [item.id, t("{name} (archived)", { name: item.name })] as const,
            ),
          ]}
          providers={providers}
          defaults={(project) =>
            taskDefaults(project, controller.preferencesOf(project), threads[0]?.provider ?? "codex")
          }
          zone={zone}
          format={format}
          save={async (task) =>
            show(await (editing.task ? call("saveTask", task, editing.task.id) : call("saveTask", task)))
          }
          close={() => edit(undefined)}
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
            confirmLabel: t("Remove task"),
            destructive: true,
            onConfirm: () => apply(call("removeTask", removing.id)),
          }}
        />
      )}
    </>
  );
}
