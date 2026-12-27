// Follows the task dialog of T3 Code's ScheduledTasksSettings.
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Server, Monitor, Plus, Trash2, TriangleAlert } from "@w-code/icons";
import { accountId, accountName, refOf } from "@w-code/agents/accounts";
import { heldAccess } from "@w-code/agents/providers";
import { speedsOf, windowsOf } from "@w-code/agents/modelOptions";
import { useLiveModels, loadModels } from "../chat/useModels";
import { modelsOf, threadModel, effortsOf, effortLabel } from "../chat/models";
import { Switch } from "../ui/Switch";
import { Destination, ScheduleFields, Enabled } from "./TaskFields";
import type { TaskIndex, TaskThread } from "@w-code/contracts";
import { onMachine } from "./taskMachines";
import { maxSteps, maxTaskName, maxTaskPrompt, type FlowStep, type TaskSettings } from "@w-code/tasks";
import { nextRun, onClock, onOpened, type TimeOfDay } from "@w-code/tasks/schedule";
import { defaultOpenedPrompt, defaultWebhookPrompt } from "@w-code/tasks/template";
import { allowsAccess, allowsProvider } from "@w-code/policy";
import { accountLabel, findAccount, useAccounts, type ShownAccount } from "../agents/accounts";
import { permissionLabels, permissionOptions } from "../chat/permissions";
import { usePolicy } from "../policy/Managed";
import { DialogActions, DialogButton, Modal } from "../ui/dialogs";
import { t } from "../i18n";

import { clock, type TimeFormat } from "../app/time";
import { Select, SuggestInput } from "../ui/Select";
import { TextArea, TextField } from "../ui/TextField";
import {
  dateTimeLocal,
  agentOf,
  daysIn,
  draftOf,
  months,
  newDraft,
  newQuestion,
  nextStep,
  relativeLabel,
  scheduleOf,
  settingsOf,
  weekdays,
  whenLabel,
  type Day,
  type Draft,
  type Start,
} from "./model";
import { GateField, PlaceField, useBranches, type ReadBranches } from "./PlaceField";
import { AskFields, OrderField, RetryField } from "./StepFields";
import { WebhookAddress, type ReadWebhook } from "./Webhook";
import { FilterFields, WebhookFields } from "./WebhookFields";

const numbered = (count: number, first: number, label: (value: number) => string = String) =>
  Array.from({ length: count }, (_, i) => [String(first + i), label(first + i)] as const);
const kinds = () =>
  [
    ["daily", t("Every day")],
    ["weekly", t("On chosen days")],
    ["interval", t("At an interval")],
    ["once", t("Once")],
    ["webhook", t("On webhook")],
    ["issues", t("On new issues")],
    ["pulls", t("On new pull requests")],
  ] as const;
const workflowKinds = () => [["manual", t("Only by hand")], ...kinds()] as const;
const startPrompt = (kind: Draft["kind"]) =>
  kind === "webhook"
    ? { prompt: defaultWebhookPrompt }
    : onOpened({ kind })
      ? { prompt: defaultOpenedPrompt }
      : {};

type Agent = Pick<
  TaskSettings,
  "provider" | "account" | "model" | "access" | "speed" | "effort" | "ultracode"
>;
/** Whose words reach the prompt besides those of the user. */
type Outside = "webhook" | "opened" | undefined;
type NoteProps = Pick<Agent, "provider" | "access"> & { outside: Outside };
/** What a permission mode means for a run that nobody watches. */
function AccessNote({ provider, access, outside: from }: NoteProps) {
  const mode = permissionOptions(provider).find((item) => item.mode === access);
  const outside =
    from &&
    " " +
      (from === "webhook"
        ? t("The text of a request comes from outside and can try to give the agent orders.")
        : t("Others can write what is opened, and their text can try to give the agent orders."));
  return access === "full-access" ? (
    <p className="st-warning" role="note">
      <TriangleAlert />
      <span>
        {t(
          "Full access runs commands and changes files without asking. Nobody is watching when a scheduled run starts, so only use it for a prompt you would run unattended. The run also gets the MCP servers that are on for this project.",
        )}
        {outside}
      </span>
    </p>
  ) : (
    <p className="st-note">
      {mode && t(mode.description)}
      {provider !== "codex" && " " + t("A run that has to ask waits in its thread until you answer.")}
      {outside}
    </p>
  );
}
function useTaskAccounts(remote?: TaskIndex) {
  const local = useAccounts();
  return remote ? remote.accounts.map((a) => ({ ...a, ready: a.enabled && a.installed })) : local;
}
type AgentProps = {
  remote?: TaskIndex;
  machine?: string;
  value: Agent;
  outside: Outside;
  change: (patch: Partial<Agent>) => void;
};
function AgentFields({ value, outside, change, machine, remote }: AgentProps) {
  const accounts = useTaskAccounts(remote);
  const localPolicy = usePolicy();
  const policy = machine ? remote?.policy : localPolicy;
  const { provider, model, access } = value;
  const local = useLiveModels();
  const [models, setModels] = useState<typeof local>({});
  const live = machine ? models : local;
  useEffect(() => {
    if (!machine) {
      loadModels(value);
      return;
    }
    let current = true;
    setModels({});
    onMachine(machine)("models", value.provider, value.account).then(
      (items) => {
        if (current) setModels({ [accountId(value)]: items });
      },
      () => {},
    );
    return () => {
      current = false;
    };
  }, [value.provider, value.account, machine]);
  const active = threadModel(value, live);
  const levels = effortsOf(active.model);
  const speeds = speedsOf(active.model);
  const windows = windowsOf(active.id);
  const reset = { effort: undefined, speed: undefined, ultracode: undefined };
  // What the task has already stays listed, so the dialog never shows another value than it saves.
  const modes = permissionOptions(provider).filter(
    ({ mode }) => allowsAccess(policy, mode) || mode === access,
  );
  function label(account: ShownAccount) {
    const agent = accountName(account);
    if (account.ready) return agent;
    return account.enabled ? t("{agent} (not installed)", { agent }) : t("{agent} (off)", { agent });
  }
  return (
    <>
      <div className="st-pair">
        <div className="st-field">
          <span className="pj-picker-label">{t("Provider")}</span>
          <Select
            label={t("Provider")}
            value={accountId(value)}
            options={[
              ...accounts
                .filter(
                  ({ id, provider, enabled }) =>
                    (enabled && allowsProvider(policy, provider)) || id === accountId(value),
                )
                .map((account) => [account.id, label(account)] as const),
              ...(findAccount(accounts, value)
                ? []
                : [[accountId(value), accountLabel(accounts, value)] as const]),
            ]}
            onChange={(id) => {
              const account = accounts.find((item) => item.id === id);
              if (!account) return;
              const { provider } = account;
              change({
                account: undefined,
                ...refOf(account),
                access: heldAccess(provider, access),
                model: "",
                ...reset,
              });
            }}
          />
        </div>
        <div className="st-field">
          <span className="pj-picker-label">{t("Model")}</span>
          <SuggestInput
            type="text"
            label={t("Model")}
            placeholder={t("CLI default")}
            maxLength={200}
            value={model}
            suggestions={modelsOf(live, value)
              .filter((m) => !m.hidden)
              .map((m) => m.id)}
            onValue={(model) => change({ model, ...reset })}
          />
        </div>
      </div>
      <div className="st-traits">
        {!!levels.length && (
          <Select
            label={t("Reasoning effort")}
            value={value.effort ?? ""}
            options={[
              ["", t("Default effort")],
              ...levels.map(({ id }) => [id, effortLabel(id)] as const),
            ]}
            onChange={(effort) => change({ effort: effort || undefined })}
          />
        )}
        {!!speeds.length && (
          <Select
            label={t("Speed")}
            value={value.speed ?? ""}
            options={[["", t("Default speed")], ...speeds.map(({ id, name }) => [id, name] as const)]}
            onChange={(speed) => change({ speed: speed || undefined })}
          />
        )}
        {!!windows.length && (
          <Select
            label={t("Context window")}
            value={active.id}
            options={windows.map(({ id, name }) => [id, name] as const)}
            onChange={(model) => change({ model })}
          />
        )}
        {active.model?.ultracode && access === "full-access" && (
          <span className="st-remote">
            {t("Ultracode")}
            <Switch
              label={t("Ultracode")}
              checked={!!value.ultracode}
              onChange={(ultracode) => change({ ultracode })}
            />
          </span>
        )}
      </div>
      <div className="st-field">
        <span className="pj-picker-label">{t("Permission mode")}</span>
        <Select
          label={t("Permission mode")}
          value={access}
          options={modes.map((item) => [item.mode, t(item.label)] as const)}
          onChange={(access) => change({ access })}
        />
        <AccessNote {...{ provider, access, outside }} />
      </div>
    </>
  );
}
type PromptProps = { value: string; hint?: string; change: (prompt: string) => void };
function PromptField({ value, hint, change }: PromptProps) {
  return (
    <div className="st-field">
      <label className="st-field">
        <span className="pj-picker-label">{t("Prompt")}</span>
        <TextArea
          aria-label={t("Prompt")}
          dir="auto"
          placeholder={t("What should the agent do each time this runs?")}
          rows={4}
          maxLength={maxTaskPrompt}
          value={value}
          onChange={(e) => change(e.target.value)}
        />
      </label>
      {hint && <p className="st-note">{hint}</p>}
    </div>
  );
}
type StepProps = { number: number; remove?: () => void; children: ReactNode };
function Step({ number, remove, children }: StepProps) {
  const name = t("Step {n}", { n: number });
  return (
    <div className="st-step" role="group" aria-label={name}>
      <div className="st-step-head">
        <h3>{name}</h3>
        {remove && (
          <button
            type="button"
            data-tip
            aria-label={t("Remove step {n}", { n: number })}
            onClick={remove}
          >
            <Trash2 />
          </button>
        )}
      </div>
      {children}
    </div>
  );
}

type TimeProps = { value: TimeOfDay; format: TimeFormat; change: (time: TimeOfDay) => void };
function TimeField({ value, format, change }: TimeProps) {
  const hour = (at: number) =>
    clock(Date.UTC(2000, 0, 1, at), format, { hour: "numeric", timeZone: "UTC" });
  return (
    <>
      <span>{t("at")}</span>
      <Select
        label={t("Hour")}
        value={String(value.hour)}
        options={numbered(24, 0, hour)}
        onChange={(next) => change({ ...value, hour: +next })}
      />
      <Select
        label={t("Minute")}
        value={String(value.minute)}
        options={numbered(60, 0, (minute) => String(minute).padStart(2, "0"))}
        onChange={(next) => change({ ...value, minute: +next })}
      />
    </>
  );
}
function DateField({ value, year, change }: { value: Day; year: number; change: (day: Day) => void }) {
  function set(patch: Partial<Day>) {
    const next = { ...value, ...patch };
    change({ ...next, day: Math.min(next.day, daysIn(next)) });
  }
  const first = Math.min(year, value.year);
  return (
    <>
      <Select
        label={t("Month")}
        value={String(value.month)}
        options={months().map((name, i) => [String(i + 1), name] as const)}
        onChange={(month) => set({ month: +month })}
      />
      <Select
        label={t("Day")}
        value={String(value.day)}
        options={numbered(daysIn(value), 1)}
        onChange={(day) => set({ day: +day })}
      />
      <Select
        label={t("Year")}
        value={String(value.year)}
        options={numbered(year + 6 - first, first)}
        onChange={(next) => set({ year: +next })}
      />
    </>
  );
}

type Props = {
  /** The task to edit, or undefined for a new one. */
  task?: TaskSettings;
  template?: Partial<Draft>;
  initialProject?: string;
  missing: boolean;
  /** Whether a new one is a workflow. */
  workflow: boolean;
  /** Every project a task can run in, by id. */
  projects: (readonly [id: string, name: string])[];
  branches: ReadBranches;
  /** The threads the workbench holds, which a task can continue. */
  threads: TaskThread[];
  machine: string;
  machines: readonly (readonly [string, string])[];
  switchMachine: (id: string) => Start;
  remote?: TaskIndex;
  disabled: boolean;
  /** What a new task in this project starts with. */
  defaults: (project: string) => Start;
  /** The time zone the host counts daily and weekly runs in. */
  zone: string;
  format: TimeFormat;
  /** Reads the address of the task's webhook, or replaces it. Absent until it is saved with one. */
  webhook?: ReadWebhook;
  save: (task: TaskSettings, signingSecret?: string) => Promise<unknown>;
  close: () => void;
};
export function TaskDialog(props: Props) {
  const { task, projects, threads, defaults, zone, format, save, close } = props;
  const accounts = useTaskAccounts(props.remote);
  const [now] = useState(Date.now);
  const [draft, setDraft] = useState<Draft>(() => {
    if (task) {
      const draft = draftOf(task, now, zone);
      if (!task.steps && task.schedule.kind === "once") draft.runAt = dateTimeLocal(task.schedule.at);
      if (!task.steps && task.schedule.kind === "interval") {
        draft.every = String(task.schedule.minutes);
        draft.unit = "minutes";
      }
      if (!task.steps && task.schedule.kind === "daily") draft.days = [0, 1, 2, 3, 4, 5, 6];
      return draft;
    }
    const start = newDraft(defaults(props.initialProject ?? ""), now, zone);
    return props.workflow
      ? { ...start, kind: "manual", steps: [nextStep(start)] }
      : {
          ...start,
          kind: "weekly",
          unit: "minutes",
          every: "15",
          start: { kind: "worktree", fromRemote: true },
          ...props.template,
        };
  });
  const { steps } = draft;
  const refs = useBranches(
    draft.start && !draft.thread ? draft.project : "",
    props.machine,
    props.branches,
  );
  // Preserve older schedules that follow the open branch on each run.
  const automatic =
    !steps &&
    !draft.thread &&
    draft.start?.kind === "worktree" &&
    !draft.start.base &&
    !(task?.start?.kind === "worktree" && !task.start.base && draft.project === task.project);
  const loadingBase = automatic && !!draft.project && !refs;
  const start =
    automatic && draft.start?.kind === "worktree" && refs
      ? {
          ...draft.start,
          base:
            refs.base ||
            (refs.names?.includes("master") && !refs.names.includes("main") ? "master" : "main"),
        }
      : draft.start;
  // A new task takes its project's permission mode and model until the user picks their own.
  const [follows, follow] = useState(!task);
  const [problem, setProblem] = useState<string>();
  const [saving, setSaving] = useState(false);
  const title = steps
    ? task
      ? t("Edit workflow")
      : t("Add workflow")
    : task
      ? t("Edit task")
      : t("New task");
  const submitLabel = steps
    ? task
      ? t("Save workflow")
      : t("Add workflow")
    : task
      ? t("Save task")
      : t("Create task");
  function edit(patch: Partial<Draft>) {
    setDraft((previous) => ({ ...previous, ...patch }));
    setProblem(undefined);
  }
  const locked = useRef(false);
  const errorLine = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (problem) errorLine.current?.scrollIntoView({ block: "nearest" });
  }, [problem]);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (locked.current || loadingBase || props.missing || props.disabled) return;
    const settings = settingsOf(
      {
        ...draft,
        start: draft.thread ? (task?.thread === draft.thread ? task.start : undefined) : start,
      },
      zone,
    );
    if (typeof settings === "string") return setProblem(settings);
    const secret = draft.secret.trim() || undefined;
    if (webhook && draft.signature && !signed && !secret)
      return setProblem(t("Enter the signing secret."));
    locked.current = true;
    setSaving(true);
    try {
      if (!bound) await save(settings, secret);
      else {
        const { provider, account, model, access, effort, speed, ultracode } = bound;
        await save({ ...settings, provider, account, model, access, effort, speed, ultracode }, secret);
      }
      close();
    } catch (error) {
      setProblem(error instanceof Error ? t(error.message) : String(error));
      locked.current = false;
      setSaving(false);
    }
  }
  const schedule = scheduleOf(draft, zone);
  const next = typeof schedule === "string" ? null : nextRun(schedule, now, zone);
  const preview =
    typeof schedule === "string"
      ? schedule
      : schedule.kind === "interval"
        ? t(
            "The first run comes one interval after you save. Runs missed while W Code is closed are not made up.",
          )
        : schedule.kind === "webhook"
          ? t(
              "Requests run one after the other. Only programs on this computer reach the address, while W Code is open. Whoever has it can start these runs.",
            )
          : schedule.kind === "manual"
            ? t("It runs when you start it on the Workflows page.")
            : onOpened(schedule)
              ? t(
                  "W Code looks every minute while it is open. What is there when you save starts nothing. Runs come one after the other, and those over the limit start later.",
                )
              : next === null
                ? t("This time has passed.")
                : t("Next run {when} ({relative}). Times are in {zone}.", {
                    when: whenLabel(next, zone, format),
                    relative: relativeLabel(next, now),
                    zone,
                  });
  // A run in a thread that is already there takes the thread's provider, model and mode.
  const bound = draft.thread ? threads.find((item) => item.id === draft.thread) : undefined;
  const webhook = draft.kind === "webhook";
  const opened = onOpened(draft);
  const outside: Outside = webhook ? "webhook" : opened ? "opened" : undefined;
  const signed = task?.schedule.kind === "webhook" && !!task.schedule.signature;
  const known = projects.some(([id]) => id === draft.project);
  const changeStep = <Step extends FlowStep>(index: number, step: Step, patch: Partial<Step>) =>
    edit({ steps: steps!.map((old, i) => (i === index ? { ...step, ...patch } : old)) });
  /** The agent a new step starts with: that of the last step that has one. */
  const lastAgent = () => steps!.flatMap((step) => ("ask" in step ? [] : [step])).at(-1) ?? draft;
  const prompt = (
    <PromptField
      value={draft.prompt}
      hint={
        webhook
          ? t(
              "{{body}} is the body of the request and {{body.action}} a field in it. {{headers.x-github-event}} and {{query.name}} work too.",
            )
          : opened
            ? t(
                "{{body.title}}, {{body.text}}, {{body.number}}, {{body.url}}, {{body.author}} and {{body.labels}} come from what was opened.",
              ) +
              (draft.kind === "pulls"
                ? " " + t("{{body.branch}} and {{body.base}} are its branches.")
                : "")
            : undefined
      }
      change={(prompt) => edit({ prompt })}
    />
  );
  const agent = (
    <AgentFields
      value={draft}
      machine={props.machine}
      remote={props.remote}
      outside={outside}
      change={(patch) => {
        follow(false);
        edit(patch);
      }}
    />
  );
  const projectField = (
    <div className="st-field">
      <span className="pj-picker-label">{t("Project")}</span>
      <Select
        label={t("Project")}
        value={draft.project}
        options={
          known
            ? projects
            : [
                ...projects,
                [draft.project, draft.project ? t("Removed project") : t("Select a project")] as const,
              ]
        }
        onChange={(project) => {
          const start = defaults(project);
          const restore = task?.project === project;
          const thread = draft.thread === undefined ? undefined : restore ? (task.thread ?? null) : null;
          edit({
            ...(follows
              ? {
                  ...start,
                  steps: steps?.map((step) => ("ask" in step ? step : { ...step, ...agentOf(start) })),
                }
              : { project }),
            thread,
            start: restore
              ? task.start
              : draft.start?.kind === "existing"
                ? { kind: "existing", path: "" }
                : draft.start
                  ? { ...draft.start, base: undefined }
                  : draft.thread
                    ? { kind: "worktree", fromRemote: true }
                    : undefined,
          });
        }}
      />
    </div>
  );
  return (
    <Modal
      label={title}
      className="wc-confirm pj-action st-dialog"
      dismissable={false}
      close={() => {
        if (!locked.current) close();
      }}
    >
      <form noValidate onSubmit={submit}>
        <div className="wc-confirm-copy">
          <h2>{title}</h2>
          <p>
            {steps
              ? t("Each step gives an agent a prompt in a new thread, or asks you something.")
              : t(
                  "Run a prompt automatically on an interval, at a fixed time, once at a set date, or when a webhook is called.",
                )}
          </p>
        </div>
        <div className="pj-picker-body st-fields" inert={saving}>
          {props.disabled && (
            <p role="alert">
              {t("Reconnect this environment with permission to manage settings before saving.")}
            </p>
          )}
          {!steps && (
            <div className="st-field">
              <span className="pj-picker-label">{t("Runs on")}</span>
              <Select
                label={t("Runs on")}
                disabled={!!task || props.disabled}
                options={props.machines.map(
                  ([id, label]) => [id, label, id ? <Server /> : <Monitor />] as const,
                )}
                value={props.machine}
                onChange={(id) => {
                  follow(true);
                  edit({
                    ...props.switchMachine(id),
                    account: undefined,
                    effort: undefined,
                    speed: undefined,
                    ultracode: undefined,
                    thread: draft.thread === undefined ? undefined : null,
                    start:
                      draft.start?.kind === "existing"
                        ? { kind: "existing", path: "" }
                        : draft.thread || draft.start
                          ? { kind: "worktree", fromRemote: true }
                          : undefined,
                  });
                }}
              />
            </div>
          )}
          <label className="st-field">
            <span className="pj-picker-label">{t("Name")}</span>
            <TextField
              aria-label={t("Name")}
              data-initial-focus
              dir="auto"
              placeholder={t("e.g. Check for Sentry issues")}
              autoComplete="off"
              maxLength={maxTaskName}
              value={draft.name}
              onChange={(e) => edit({ name: e.target.value })}
            />
          </label>
          {!steps && <Destination {...{ draft, edit, threads }} />}
          {steps && projectField}
          <PlaceField
            projectField={steps ? undefined : projectField}
            known={refs}
            bound={!!draft.thread}
            value={start}
            use={steps ? "steps" : draft.thread === null ? "thread" : "run"}
            change={(start) => edit({ start })}
          />
          {!steps && prompt}
          {steps ? (
            <>
              <Step number={1}>
                {prompt}
                {agent}
                <RetryField value={draft.retries} change={(retries) => edit({ retries })} />
              </Step>
              {steps.map((step, i) => (
                <Step
                  key={i}
                  number={i + 2}
                  remove={
                    steps.length > 1
                      ? () => edit({ steps: steps.filter((_, at) => at !== i) })
                      : undefined
                  }
                >
                  <OrderField
                    number={i + 2}
                    value={step.together}
                    change={(together) => changeStep(i, step, { together })}
                  />
                  {"ask" in step ? (
                    <AskFields value={step} change={(patch) => changeStep(i, step, patch)} />
                  ) : (
                    <>
                      <PromptField
                        value={step.prompt}
                        hint={t(
                          "{{previous}} is the last message of the step before, and {{steps.1}} that of step 1.",
                        )}
                        change={(prompt) => changeStep(i, step, { prompt })}
                      />
                      <AgentFields
                        value={step}
                        outside={outside}
                        change={(patch) => {
                          follow(false);
                          changeStep(i, step, patch);
                        }}
                      />
                      <RetryField
                        value={step.retries}
                        change={(retries) => changeStep(i, step, { retries })}
                      />
                    </>
                  )}
                </Step>
              ))}
              {steps.length + 1 < maxSteps && (
                <div className="st-add">
                  <button
                    type="button"
                    className="pref-action"
                    onClick={() => edit({ steps: [...steps, nextStep(lastAgent())] })}
                  >
                    <Plus />
                    {t("Add step")}
                  </button>
                  <button
                    type="button"
                    className="pref-action"
                    onClick={() => edit({ steps: [...steps, newQuestion()] })}
                  >
                    <Plus />
                    {t("Add question")}
                  </button>
                </div>
              )}
            </>
          ) : bound ? (
            <div className="st-field">
              <span className="pj-picker-label">{t("Permission mode")}</span>
              <p className="st-note">
                {t("{mode}, with {agent}, as set in the thread.", {
                  mode: t(permissionLabels[bound.access]),
                  agent: accountLabel(accounts, bound),
                })}
              </p>
              <AccessNote provider={bound.provider} access={bound.access} outside={outside} />
            </div>
          ) : (
            agent
          )}
          {!steps ? (
            <ScheduleFields {...{ draft, zone, edit }} />
          ) : (
            <div className="st-field">
              <span className="pj-picker-label">{t("Schedule")}</span>
              <div className="st-when" role="group" aria-label={t("Schedule")}>
                <Select
                  label={t("Repeat")}
                  value={draft.kind}
                  options={steps ? workflowKinds() : kinds()}
                  onChange={(kind) =>
                    edit({
                      kind,
                      ...(!draft.prompt.trim() && startPrompt(kind)),
                    })
                  }
                />
                {webhook || opened ? (
                  <>
                    <span>{t("up to")}</span>
                    <TextField
                      inputMode="numeric"
                      aria-label={t("Runs an hour")}
                      maxLength={2}
                      value={draft.perHour}
                      onChange={(e) => edit({ perHour: e.target.value })}
                    />
                    <span>{t("runs an hour")}</span>
                  </>
                ) : draft.kind === "interval" ? (
                  <>
                    <span>{t("every")}</span>
                    <TextField
                      inputMode="numeric"
                      aria-label={t("Interval")}
                      maxLength={6}
                      value={draft.every}
                      onChange={(e) => edit({ every: e.target.value })}
                    />
                    <Select
                      label={t("Interval unit")}
                      value={draft.unit}
                      options={[
                        ["minutes", t("minutes")],
                        ["hours", t("hours")],
                      ]}
                      onChange={(unit) => edit({ unit })}
                    />
                  </>
                ) : draft.kind === "manual" ? null : (
                  <>
                    {draft.kind === "once" && (
                      <DateField
                        value={draft.date}
                        year={new Date(now).getFullYear()}
                        change={(date) => edit({ date })}
                      />
                    )}
                    <TimeField value={draft.time} format={format} change={(time) => edit({ time })} />
                  </>
                )}
              </div>
              {draft.kind === "weekly" && (
                <div className="st-days" role="group" aria-label={t("Days")}>
                  {weekdays().map((name, day) => (
                    <button
                      key={name}
                      type="button"
                      aria-pressed={draft.days.includes(day)}
                      onClick={() =>
                        edit({
                          days: draft.days.includes(day)
                            ? draft.days.filter((item) => item !== day)
                            : [...draft.days, day].sort((a, b) => a - b),
                        })
                      }
                    >
                      {name}
                    </button>
                  ))}
                </div>
              )}
              <p className="st-note">{preview}</p>
            </div>
          )}
          {!steps && opened && <p className="st-note">{preview}</p>}
          {onClock(draft) && <GateField value={draft.gate ?? ""} change={(gate) => edit({ gate })} />}
          {opened && (
            <FilterFields
              filters={draft.filters}
              hint={{
                path: "body.author",
                value: "kim, sam",
                note: t("Only what passes every filter starts a run."),
              }}
              change={edit}
            />
          )}
          {webhook && (
            <>
              <div className="st-field">
                <span className="pj-picker-label">{t("Webhook URL")}</span>
                {props.webhook ? (
                  <WebhookAddress read={props.webhook} />
                ) : (
                  <p className="st-note">{t("The URL appears after you save.")}</p>
                )}
              </div>
            </>
          )}
          {webhook && <WebhookFields draft={draft} signed={signed} change={edit} />}
          {!steps && <Enabled {...{ draft, edit }} />}
        </div>
        {(problem || props.missing) && (
          <p className="st-problem" role="alert" ref={errorLine}>
            {props.missing ? t("This scheduled task no longer exists.") : problem}
          </p>
        )}
        <DialogActions>
          <DialogButton disabled={saving} onClick={close}>
            {t("Cancel")}
          </DialogButton>
          <DialogButton
            type="submit"
            variant="primary"
            disabled={saving || loadingBase || props.missing || props.disabled}
          >
            {submitLabel}
          </DialogButton>
        </DialogActions>
      </form>
    </Modal>
  );
}
