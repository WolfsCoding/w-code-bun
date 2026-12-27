// The page follows T3 Code's ScheduledTasksSettings.
import { use, useEffect, useState, useRef } from "react";
import {
  Layers,
  Monitor,
  Server,
  Inbox,
  Pencil,
  Play,
  Plus,
  Square,
  Trash2,
  Workflow,
} from "@w-code/icons";
import type { Info, Thread, TaskIndex, TaskThread } from "@w-code/contracts";
import type { ScheduledTask, TaskList, TaskRun, TaskSettings } from "@w-code/tasks";
import { onClock, onOpened } from "@w-code/tasks/schedule";
import { call } from "../app/api";
import { OpenLinkedThread } from "../connect/LinkedThreads";
import { ScopeBar, type ScopeBarProps } from "../settings/ScopeBar";
import { Select } from "../ui/Select";
import { onMachine, useTaskMachines } from "./taskMachines";
import type { TaskSection } from "./TaskPage";
import { ConfirmDialog } from "../ui/dialogs";
import { Group, Row } from "../settings/Controls";
import { Switch } from "../ui/Switch";
import type { SettingsController } from "../settings/preferences";
import type { ProjectActions } from "../app/workspace";
import { Deliveries } from "./Deliveries";
import { needsYou, relativeLabel, runLabel, scheduleLabel, taskDefaults, whenLabel } from "./model";
import { NeedsYou } from "./NeedsYou";
import { Runs } from "./Runs";
import type { Draft } from "./model";
import { TaskPage } from "./TaskPage";
import { TaskDialog } from "./TaskDialog";
import "./tasks.css";

const text = {
  icon: Workflow,
  title: () => "Workflows",
  pause: () => "Pause all schedules",
  paused: () =>
    "Nothing starts on a schedule or a webhook while this is on, scheduled tasks included. Run now still works. Tasks only run while W Code is open.",
  empty: () => "No workflows",
  about: () => "A workflow gives several agents a prompt each, one after the other.",
  addOne: () => "Add a workflow",
  hint: () =>
    "Up to 10 steps, each with its own agent. A step can use what the steps before it answered.",
  add: () => "Add workflow",
  remove: () => "Remove workflow",
};

type Props = {
  scopeBar: ScopeBarProps;
  info: Info;
  linked?: string;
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
  const { scopeBar, linked, info } = props;
  const remote = useTaskMachines(!workflows && !!info.remote && !info.remote.device);
  const openRemote = use(OpenLinkedThread);
  const [filter, select] = useState("*");
  const [machine, chooseMachine] = useState("");
  const [remoteProject, chooseProject] = useState<string>();
  const machineOf = (id: string) => remote.sources.find((source) => source.machine.id === id);
  const remoteKey = (machine: string, id: string) => JSON.stringify([machine, id]);
  const additional = remote.sources.flatMap(({ machine, data }) =>
    (data?.projects ?? []).map(
      (project) =>
        [
          {
            ...project,
            id: remoteKey(machine.id, project.id),
            name: project.name + " · " + (machine.alias || machine.label),
          },
        ] as [typeof project],
    ),
  );
  const remoteGroup = additional.find(([item]) => item.id === remoteProject);
  const active = (id: string) => filter === "*" || filter === id;
  const bar: ScopeBarProps = !remote.sources.length
    ? scopeBar
    : {
        ...scopeBar,
        groups: [...scopeBar.groups, ...additional],
        group: remoteGroup ?? scopeBar.group,
        checkout: remoteGroup ? undefined : scopeBar.checkout,
        machine: (
          <Select
            label="Environment scope"
            value={filter}
            options={[
              ["*", "All environments", <Layers />],
              ["", "Local", <Monitor />],
              ...remote.sources.map(
                ({ machine }) => [machine.id, machine.alias || machine.label, <Server />] as const,
              ),
            ]}
            onChange={select}
          />
        ),
        chooseProject(id) {
          if (additional.some(([item]) => item.id === id)) chooseProject(id);
          else {
            chooseProject(undefined);
            scopeBar.chooseProject(id);
          }
        },
      };
  const scope = workflows
    ? undefined
    : bar.checkout
      ? [bar.checkout.id]
      : bar.group?.map((item) => item.id);
  const [list, setList] = useState<TaskList>();
  const [failure, setFailure] = useState("");
  const [editing, edit] = useState<{ task?: ScheduledTask; template?: Partial<Draft> }>();
  const [removing, confirm] = useState<ScheduledTask>();
  const [inbox, inspect] = useState<ScheduledTask>();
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
  const localTitles = new Map(threads.map((thread) => [thread.id, thread.title]));
  const settings = ({ id: _, next: __, problem: ___, runs: ____, ...task }: ScheduledTask) =>
    task satisfies TaskSettings;
  const tasks =
    list?.tasks.filter(
      (task) => Boolean(task.steps) === workflows && (!scope || scope.includes(task.project)),
    ) ?? [];
  const source = machineOf(machine);
  const data = source?.data;
  const titles = machine ? new Map(data?.threads.map((item) => [item.id, item.title])) : localTitles;
  function choicesFor(id: string): TaskIndex["projects"] {
    const options = id
      ? (machineOf(id)?.data?.projects ?? [])
      : [...projects.list, ...projects.archived];
    return options.filter((item) => !scope || scope.includes(id ? remoteKey(id, item.id) : item.id));
  }
  function preferredFor(id: string) {
    const choices = choicesFor(id);
    return (
      choices.find((item) => item.pinned && !item.archived) ??
      choices.find((item) => !item.archived) ??
      (scope ? choices[0] : undefined)
    );
  }
  const writable = (id: string) => {
    const source = machineOf(id);
    return id
      ? !!source?.data?.writable && !source.error && source.machine.link === "full"
      : !info.remote?.scopes || info.remote.scopes.includes("settings");
  };
  const environments = ["", ...remote.sources.map((source) => source.machine.id)].filter(
    (id) => active(id) && writable(id) && (!scope || choicesFor(id).length),
  );
  const options = environments.map(
    (id) =>
      [
        id,
        machineOf(id)?.machine.alias ||
          machineOf(id)?.machine.label ||
          (info.remote?.device && info.remote.host) ||
          "Local",
      ] as const,
  );
  function openOn(id: string, thread: string) {
    if (!id) return localTitles.has(thread) ? () => open(thread) : undefined;
    const source = machineOf(id);
    const item = source?.data?.threads.find((t) => t.id === thread);
    return source && item
      ? () => openRemote({ machine: source.machine, thread: item }, false)
      : undefined;
  }
  function showOn(id: string, list: TaskList) {
    if (id) remote.show(id, list);
    else show(list);
  }
  async function applyOn(id: string, promise: Promise<TaskList>) {
    if (!id) return apply(promise);
    setFailure("");
    try {
      showOn(id, await promise);
    } catch (error) {
      setFailure((error as Error).message);
    }
  }
  const linkedTask = tasks.find((task) => task.id === linked);
  const opened = useRef<string>(undefined);
  useEffect(() => {
    if (!linkedTask || opened.current === linkedTask.id) return;
    opened.current = linkedTask.id;
    edit((current) => current ?? { task: linkedTask });
  }, [linkedTask]);
  if (!list)
    return failure ? (
      <p role="alert">Could not load scheduled tasks · {failure}</p>
    ) : (
      <div className="pref-group st-loading" role="status" aria-label="Loading scheduled tasks…">
        <div />
        <div />
      </div>
    );
  const { paused } = list;
  const zone = data?.list.zone ?? list.zone;
  const request = onMachine(machine);
  const sections: TaskSection[] = [];
  function section(id: string, label: string, list: TaskList, threads: TaskThread[]) {
    if (!active(id)) return;
    const apply = (promise: Promise<TaskList>) => applyOn(id, promise);
    const call = onMachine(id);
    sections.push({
      machine: id,
      label,
      list,
      now,
      format,
      writable: writable(id),
      tasks: list.tasks.filter(
        (task) =>
          !task.steps && (!scope || scope.includes(id ? remoteKey(id, task.project) : task.project)),
      ),
      titles: new Map(threads.map((item) => [item.id, item.title])),
      unavailable: !id && !!linked && !linkedTask,
      when: (time) => whenLabel(time, list.zone, format),
      opener: (thread) => openOn(id, thread),
      apply,
      edit: (task) => {
        chooseMachine(id);
        edit({ task });
      },
      remove: (task) => {
        chooseMachine(id);
        confirm(task);
      },
      inspect: (task) => {
        chooseMachine(id);
        inspect(task);
      },
      toggle: (task, enabled) => apply(call("saveTask", { ...settings(task), enabled }, task.id)),
    });
  }
  section("", "Local", list, threads);
  const errors = remote.failure ? [remote.failure] : [];
  let loading = false;
  for (const { machine, data, error } of remote.sources) {
    if (!active(machine.id)) continue;
    const label = machine.alias || machine.label;
    if (error) errors.push(`Could not load scheduled tasks on ${label}` + " · " + error);
    else if (data) section(machine.id, label, data.list, data.threads);
    else loading = true;
  }
  const editorThreads = machine
    ? (data?.threads ?? [])
    : threads.filter((item) => item.messages.length || item.id === editing?.task?.thread);
  const choices = choicesFor(machine);
  const preferred = preferredFor(machine);
  function defaultsFor(id: string, project: string) {
    const data = machineOf(id)?.data;
    return id
      ? {
          project,
          provider: data?.accounts.find((a) => a.enabled && a.installed)?.provider ?? "codex",
          access: "approval-required" as const,
          model: "",
        }
      : taskDefaults(project, controller.preferencesOf(project), threads[0] ?? { provider: "codex" });
  }
  function status(task: ScheduledTask) {
    const [last] = task.runs;
    const { kind } = task.schedule;
    const next =
      kind === "manual"
        ? "Runs when you start it"
        : !task.enabled
          ? "Off"
          : task.next === null && onClock(task.schedule)
            ? "No run left"
            : paused
              ? "Paused"
              : task.problem
                ? `Could not look: ${task.problem}`
                : task.next !== null
                  ? `Next run ${whenLabel(task.next, zone, format)} (${relativeLabel(task.next, now)})`
                  : kind === "webhook"
                    ? "Runs when its URL gets a request"
                    : "Looks every minute";
    if (!last) return next;
    const relative = relativeLabel(last.started, now);
    return next + " · " + `Last run ${relative}: ${runLabel(last)}`;
  }
  function under(task: ScheduledTask) {
    const place = task.start && !task.thread ? " · " + "New worktree" : "";
    if (task.steps) return " · " + `${task.steps.length + 1} steps` + place;
    if (task.thread === undefined) return place;
    if (!task.thread) return " · " + "Continues its first thread" + place;
    const title = titles.get(task.thread) ?? "a thread";
    return " · " + (task.fresh ? `Posts in “${title}”` : `Continues “${title}”`);
  }
  const when = (time: number) => whenLabel(time, zone, format);
  const activeRun = ({ outcome }: TaskRun) => outcome === "running" || outcome === "waiting";
  const opener = (thread: string) => openOn(machine, thread);
  return (
    <>
      {failure && <p role="alert">{failure}</p>}
      {!workflows ? (
        <>
          {!!bar.groups.length && <ScopeBar {...bar} />}
          <TaskPage
            {...{ sections, loading, errors }}
            create={
              options.length
                ? (template) => {
                    chooseMachine(options[0][0]);
                    edit({ template });
                  }
                : undefined
            }
          />
        </>
      ) : (
        <>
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
              <div
                key={task.id}
                id={"pref-task-" + task.id}
                tabIndex={-1}
                className="pref-row pref-tall"
              >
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
                      label={`Run ${task.name} on its schedule`}
                      checked={task.enabled}
                      onChange={(enabled) =>
                        apply(call("saveTask", { ...settings(task), enabled }, task.id))
                      }
                    />
                  )}
                  {task.runs.some(activeRun) ? (
                    <button
                      data-tip="Stop the run"
                      aria-label={`Stop ${task.name}`}
                      onClick={() => apply(call("stopTask", task.id))}
                    >
                      <Square />
                    </button>
                  ) : (
                    task.schedule.kind !== "webhook" &&
                    !onOpened(task.schedule) && (
                      <button
                        data-tip="Run now"
                        aria-label={`Run ${task.name} now`}
                        onClick={() => apply(call("runTask", task.id))}
                      >
                        <Play />
                      </button>
                    )
                  )}
                  {task.schedule.kind === "webhook" && (
                    <button
                      data-tip="Requests"
                      aria-label={`Requests to ${task.name}`}
                      onClick={() => inspect(task)}
                    >
                      <Inbox />
                    </button>
                  )}
                  <button data-tip aria-label={`Edit ${task.name}`} onClick={() => edit({ task })}>
                    <Pencil />
                  </button>
                  <button data-tip aria-label={`Remove ${task.name}`} onClick={() => confirm(task)}>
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
        </>
      )}
      {editing && (
        <TaskDialog
          task={editing.task && settings(editing.task)}
          workflow={workflows}
          template={editing.template}
          initialProject={preferred?.id}
          machine={machine}
          machines={options}
          remote={data}
          disabled={!writable(machine)}
          switchMachine={(id) => {
            chooseMachine(id);
            return defaultsFor(id, preferredFor(id)?.id ?? "");
          }}
          missing={
            !!editing.task &&
            !!(machine ? data?.list : list) &&
            !(machine ? data!.list : list).tasks.some((task) => task.id === editing.task?.id)
          }
          projects={choices.map(
            (item) => [item.id, item.archived ? `${item.name} (archived)` : item.name] as const,
          )}
          threads={editorThreads}
          branches={async (project) => {
            const { root } = choices.find(({ id }) => id === project)!;
            const info = await request("worktreeStart", root);
            if (!info) throw Error("No worktree available.");
            return {
              names: info.bases.map((item) => item.ref),
              base: info.base,
              paths: info.trees.map((item) => item.path),
            };
          }}
          defaults={(project) => defaultsFor(machine, project)}
          zone={zone}
          format={format}
          webhook={
            editing.task?.schedule.kind === "webhook"
              ? (replace) => request("taskWebhook", editing.task!.id, replace)
              : undefined
          }
          save={async (task, secret) => {
            const original = editing.task;
            const live = (data?.list ?? list).tasks.find((item) => item.id === original?.id);
            // The first scheduled run can bind its thread while the editor is open.
            if (
              original?.thread === null &&
              task.thread === null &&
              live?.thread &&
              live.project === task.project
            )
              task = { ...task, thread: live.thread, start: live.start };
            showOn(machine, await request("saveTask", task, original?.id, secret));
          }}
          close={() => {
            edit(undefined);
            if (linked)
              requestAnimationFrame(() =>
                document
                  .getElementById("pref-task-" + linked)
                  ?.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')
                  ?.focus(),
              );
          }}
        />
      )}
      {inbox && (
        <Deliveries
          task={inbox}
          machine={machine}
          version={source?.version ?? version}
          {...{ when, opener }}
          close={() => inspect(undefined)}
        />
      )}
      {removing && (
        <ConfirmDialog
          close={() => confirm(undefined)}
          dialog={{
            title: !workflows ? `Delete "${removing.name}"?` : `Remove “${removing.name}”?`,
            description: !workflows
              ? "This cannot be undone."
              : "It stops running and its list of runs is removed. The threads it created stay.",
            confirmLabel: workflows ? text.remove() : "Delete",
            destructive: true,
            onConfirm: () => applyOn(machine, request("removeTask", removing.id)),
          }}
        />
      )}
    </>
  );
}
