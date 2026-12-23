// The page follows T3 Code's ScheduledTasksSettings.
import { Fragment, useEffect, useState } from "react";
import { CalendarClock, ChevronRight, Pencil, Play, Plus, Square, Trash2, Workflow } from "lucide-react";
import type { Info, Thread } from "../../../packages/protocol";
import type { ScheduledTask, StepRun, TaskList, TaskRun, TaskSettings } from "../../../packages/tasks";
import { call } from "../api";
import { ConfirmDialog } from "../dialogs";
import { Group, Row, Switch } from "../settings/Controls";
import type { SettingsController } from "../settings/preferences";
import type { ProjectActions } from "../workspace";
import { relativeLabel, runLabel, scheduleLabel, taskDefaults, whenLabel } from "./model";
import { TaskDialog } from "./TaskDialog";
import "./tasks.css";

type StepProps = {
  run: number;
  number: number;
  step: StepRun;
  /** Shows the thread of the step, or absent when it is gone. */
  open?: () => void;
};
function StepRow({ run, number, step, open }: StepProps) {
  const [result, setResult] = useState<string>();
  const shown = result !== undefined;
  async function toggle() {
    if (shown) return setResult(undefined);
    try {
      setResult((await call("stepResult", run, number)) || "This step ended without a message.");
    } catch (error) {
      setResult(error instanceof Error ? error.message : String(error));
    }
  }
  return (
    <>
      <li data-outcome={step.outcome}>
        <span>Step {number}</span>
        <span className="st-outcome">{runLabel(step)}</span>
        {step.outcome === "completed" && (
          <button
            className="pref-action"
            aria-label={"Result of step " + number}
            aria-expanded={shown}
            onClick={toggle}
          >
            {shown ? "Hide result" : "Show result"}
          </button>
        )}
        {open ? (
          <button className="pref-action" onClick={open}>
            Open thread
          </button>
        ) : (
          <span className="st-gone">Thread removed</span>
        )}
      </li>
      {shown && (
        <li className="st-result">
          <pre tabIndex={0}>{result}</pre>
        </li>
      )}
    </>
  );
}

const texts = {
  tasks: {
    title: "Scheduled tasks",
    what: "task",
    pause: "Pause all scheduled tasks",
    icon: CalendarClock,
    empty: "No scheduled tasks",
    about: "A task sends a prompt to a new thread, or on to the same one, at the times you choose.",
    add: "A prompt, the project it runs in, and when. Runs show in the sidebar as threads.",
  },
  workflows: {
    title: "Workflows",
    what: "workflow",
    pause: "Pause all schedules",
    icon: Workflow,
    empty: "No workflows",
    about: "A workflow gives several agents a prompt each, one after the other.",
    add: "Up to 10 steps, each with its own agent. A step can use what the steps before it answered.",
  },
};

type Props = {
  /** Shows the tasks with several steps instead of those with one. */
  workflows?: boolean;
  controller: SettingsController;
  projects: ProjectActions;
  providers: Info["providers"];
  threads: Thread[];
  /** Changes whenever the host's tasks or their runs changed. */
  version: number;
  /** Shows a thread that a run created. */
  open: (thread: string) => void;
};
export function ScheduledTasks(props: Props) {
  const { workflows = false, controller, projects, providers, threads, version, open } = props;
  const text = texts[workflows ? "workflows" : "tasks"];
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
  const { paused, zone } = list;
  const tasks = list.tasks.filter((task) => (task.steps !== undefined) === workflows);
  function status(task: ScheduledTask) {
    const [last] = task.runs;
    const { kind } = task.schedule;
    const next =
      kind === "manual"
        ? "Runs when you start it"
        : !task.enabled
          ? "Off"
          : task.next === null && kind !== "webhook"
            ? "No run left"
            : paused
              ? "Paused"
              : task.next === null
                ? "Runs when its URL gets a request"
                : `Next run ${whenLabel(task.next, zone, format)} (${relativeLabel(task.next, now)})`;
    return last ? `${next} · Last run ${relativeLabel(last.started, now)}: ${runLabel(last)}` : next;
  }
  const under = (task: ScheduledTask) =>
    task.steps
      ? ` · ${task.steps.length + 1} steps`
      : task.thread === undefined
        ? ""
        : " · Continues " +
          (task.thread ? "“" + (titles.get(task.thread) ?? "a thread") + "”" : "its first thread");
  const active = ({ outcome }: TaskRun) => outcome === "running" || outcome === "waiting";
  const opener = (thread: string) => (titles.has(thread) ? () => open(thread) : undefined);
  return (
    <>
      {failure && <p role="alert">{failure}</p>}
      <Group title={text.title} hideTitle>
        <Row
          id={workflows ? "workflows-pause" : "tasks-pause"}
          title={text.pause}
          description={
            "Nothing starts on a schedule or a webhook while this is on" +
            (workflows ? ", scheduled tasks included" : "") +
            ". Run now still works. Tasks only run while W Code is open."
          }
        >
          <Switch
            title={text.pause}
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
                {under(task)}
              </p>
              <p className="st-status">{status(task)}</p>
            </div>
            <div className="pref-control pj-controls">
              {task.schedule.kind !== "manual" && (
                <Switch
                  title={"Run " + task.name + " on its schedule"}
                  value={task.enabled}
                  update={(enabled) => apply(call("saveTask", { ...settings(task), enabled }, task.id))}
                />
              )}
              {task.runs.some(active) ? (
                <button
                  data-tip="Stop the run"
                  aria-label={"Stop " + task.name}
                  onClick={() => apply(call("stopTask", task.id))}
                >
                  <Square />
                </button>
              ) : (
                task.schedule.kind !== "webhook" && (
                  <button
                    data-tip="Run now"
                    aria-label={"Run " + task.name + " now"}
                    onClick={() => apply(call("runTask", task.id))}
                  >
                    <Play />
                  </button>
                )
              )}
              <button data-tip aria-label={"Edit " + task.name} onClick={() => edit({ task })}>
                <Pencil />
              </button>
              <button data-tip aria-label={"Remove " + task.name} onClick={() => confirm(task)}>
                <Trash2 />
              </button>
            </div>
            {task.runs.length > 0 && (
              <details className="pref-licenses st-runs" open={workflows}>
                <summary>
                  <ChevronRight />
                  Recent runs
                </summary>
                <ul aria-label={"Recent runs of " + task.name}>
                  {task.runs.map((run) => (
                    <Fragment key={run.id}>
                      <li data-outcome={run.outcome}>
                        <span>{whenLabel(run.started, zone, format)}</span>
                        <span className="st-outcome">
                          {run.slot === undefined && (run.webhook ? "On webhook. " : "Run by hand. ")}
                          {runLabel(run)}
                        </span>
                        {"thread" in run &&
                          !run.steps &&
                          (titles.has(run.thread) ? (
                            <button className="pref-action" onClick={() => open(run.thread)}>
                              Open thread
                            </button>
                          ) : (
                            <span className="st-gone">Thread removed</span>
                          ))}
                      </li>
                      {"steps" in run && run.steps && (
                        <li className="st-steps">
                          <ol aria-label={"Steps of the run on " + whenLabel(run.started, zone, format)}>
                            {run.steps.map((step, i) => (
                              <StepRow
                                key={i}
                                run={run.id}
                                number={i + 1}
                                step={step}
                                open={opener(step.thread)}
                              />
                            ))}
                          </ol>
                        </li>
                      )}
                    </Fragment>
                  ))}
                </ul>
              </details>
            )}
          </div>
        ))}
        {tasks.length === 0 && (
          <div className="pref-empty">
            <text.icon />
            <h3>{text.empty}</h3>
            <p>{text.about}</p>
          </div>
        )}
        <Row id={workflows ? "workflows" : "tasks"} title={"Add a " + text.what} description={text.add}>
          <button className="pref-action" disabled={!projects.list.length} onClick={() => edit({})}>
            <Plus />
            Add {text.what}
          </button>
        </Row>
      </Group>
      {editing && (
        <TaskDialog
          task={editing.task && settings(editing.task)}
          workflow={workflows}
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
            confirmLabel: "Remove " + text.what,
            destructive: true,
            onConfirm: () => apply(call("removeTask", removing.id)),
          }}
        />
      )}
    </>
  );
}
