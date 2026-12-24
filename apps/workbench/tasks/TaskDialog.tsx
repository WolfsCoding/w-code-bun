// Follows the task dialog of T3 Code's ScheduledTasksSettings.
import { useState, type FormEvent, type ReactNode } from "react";
import { Plus, Trash2, TriangleAlert } from "lucide-react";
import { accountId, accountName, refOf } from "../../../packages/agents/accounts";
import { heldAccess } from "../../../packages/agents/providers";
import { isTextProvider } from "../../../packages/preferences";
import type { Thread } from "../../../packages/protocol";
import {
  maxSteps,
  maxTaskName,
  maxTaskPrompt,
  type TaskSettings,
  type TaskStep,
} from "../../../packages/tasks";
import { nextRun, type TimeOfDay } from "../../../packages/tasks/schedule";
import { defaultWebhookPrompt } from "../../../packages/tasks/template";
import { accountLabel, findAccount, useAccounts } from "../accounts";
import { permissionLabels, permissionOptions } from "../chat/permissions";
import { Modal } from "../dialogs";
import { models } from "../settings/Controls";
import { clock, type TimeFormat } from "../time";
import { Select, SuggestInput } from "../ui/Select";
import {
  continuable,
  daysIn,
  draftOf,
  months,
  newDraft,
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
import { WebhookAddress, type ReadWebhook } from "./Webhook";

const numbered = (count: number, first: number, label: (value: number) => string = String) =>
  Array.from({ length: count }, (_, i) => [String(first + i), label(first + i)] as const);
const kinds = [
  ["daily", "Every day"],
  ["weekly", "On chosen days"],
  ["interval", "At an interval"],
  ["once", "Once"],
  ["webhook", "On webhook"],
] as const;
const workflowKinds = [["manual", "Only by hand"], ...kinds] as const;
const destinations = [
  ["new", "New thread each run"],
  ["one", "One thread, continuing the conversation"],
] as const;

type Agent = Pick<TaskSettings, "provider" | "account" | "model" | "access">;
const requestHint =
  "{{body}} is the body of the request and {{body.action}} a field in it. {{headers.x-github-event}} and {{query.name}} work too.";
const outside = " The text of a request comes from outside and can try to give the agent orders.";
/** What a permission mode means for a run that nobody watches. */
type NoteProps = Pick<Agent, "provider" | "access"> & { webhook: boolean };
function AccessNote({ provider, access, webhook }: NoteProps) {
  return access === "full-access" ? (
    <p className="st-warning" role="note">
      <TriangleAlert />
      <span>
        Full access runs commands and changes files without asking. Nobody is watching when a scheduled
        run starts, so only use it for a prompt you would run unattended. The run also gets the MCP
        servers that are on for this project.{webhook && outside}
      </span>
    </p>
  ) : (
    <p className="st-note">
      {permissionOptions(provider).find((item) => item.mode === access)?.description}
      {provider !== "codex" && " A run that has to ask waits in its thread until you answer."}
      {webhook && outside}
    </p>
  );
}
type AgentProps = {
  value: Agent;
  webhook: boolean;
  change: (patch: Partial<Agent>) => void;
};
function AgentFields({ value, webhook, change }: AgentProps) {
  const accounts = useAccounts();
  const { provider, model, access } = value;
  return (
    <>
      <div className="st-pair">
        <div className="st-field">
          <span className="pj-picker-label">Provider</span>
          <Select
            label="Provider"
            value={accountId(value)}
            options={[
              ...accounts
                .filter(({ id, enabled }) => enabled || id === accountId(value))
                .map(
                  (account) =>
                    [
                      account.id,
                      accountName(account) +
                        (account.ready ? "" : account.enabled ? " (not installed)" : " (off)"),
                    ] as const,
                ),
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
              });
            }}
          />
        </div>
        <div className="st-field">
          <span className="pj-picker-label">Model</span>
          <SuggestInput
            type="text"
            label="Model"
            placeholder="CLI default"
            maxLength={200}
            value={model}
            suggestions={isTextProvider(provider) ? models[provider] : []}
            onValue={(model) => change({ model })}
          />
        </div>
      </div>
      <div className="st-field">
        <span className="pj-picker-label">Permission mode</span>
        <Select
          label="Permission mode"
          value={access}
          options={permissionOptions(provider).map((item) => [item.mode, item.label] as const)}
          onChange={(access) => change({ access })}
        />
        <AccessNote {...{ provider, access, webhook }} />
      </div>
    </>
  );
}
type PromptProps = { value: string; hint?: string; change: (prompt: string) => void };
function PromptField({ value, hint, change }: PromptProps) {
  return (
    <div className="st-field">
      <label className="st-field">
        <span className="pj-picker-label">Prompt</span>
        <textarea
          placeholder="What the agent should do on every run"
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
  const name = "Step " + number;
  return (
    <div className="st-step" role="group" aria-label={name}>
      <div className="st-step-head">
        <h3>{name}</h3>
        {remove && (
          <button type="button" data-tip aria-label={"Remove step " + number} onClick={remove}>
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
      <span>at</span>
      <Select
        label="Hour"
        value={String(value.hour)}
        options={numbered(24, 0, hour)}
        onChange={(next) => change({ ...value, hour: +next })}
      />
      <Select
        label="Minute"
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
        label="Month"
        value={String(value.month)}
        options={numbered(12, 1, (month) => months[month - 1])}
        onChange={(month) => set({ month: +month })}
      />
      <Select
        label="Day"
        value={String(value.day)}
        options={numbered(daysIn(value), 1)}
        onChange={(day) => set({ day: +day })}
      />
      <Select
        label="Year"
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
  /** Whether a new one is a workflow. */
  workflow: boolean;
  /** Every project a task can run in, by id. */
  projects: (readonly [id: string, name: string])[];
  /** The threads the workbench holds, which a task can continue. */
  threads: Thread[];
  /** What a new task in this project starts with. */
  defaults: (project: string) => Start;
  /** The time zone the host counts daily and weekly runs in. */
  zone: string;
  format: TimeFormat;
  /** Reads the address of the task's webhook, or replaces it. Absent until it is saved with one. */
  webhook?: ReadWebhook;
  save: (task: TaskSettings) => Promise<unknown>;
  close: () => void;
};
export function TaskDialog(props: Props) {
  const { task, projects, threads, defaults, zone, format, save, close } = props;
  const accounts = useAccounts();
  const [now] = useState(Date.now);
  const [draft, setDraft] = useState<Draft>(() => {
    if (task) return draftOf(task, now, zone);
    const start = newDraft(defaults(projects[0]?.[0] ?? ""), now, zone);
    return props.workflow ? { ...start, kind: "manual", steps: [nextStep(start)] } : start;
  });
  const { steps } = draft;
  // A new task takes its project's permission mode and model until the user picks their own.
  const [follows, follow] = useState(!task);
  const [problem, setProblem] = useState<string>();
  const [saving, setSaving] = useState(false);
  const what = steps ? "workflow" : "task";
  const title = (task ? "Edit " : "Add ") + (steps ? "workflow" : "scheduled task");
  function edit(patch: Partial<Draft>) {
    setDraft({ ...draft, ...patch });
    setProblem(undefined);
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    const settings = settingsOf(draft, zone);
    if (typeof settings === "string") return setProblem(settings);
    setSaving(true);
    try {
      if (!bound) await save(settings);
      else {
        const { provider, account, model, access } = bound;
        await save({ ...settings, provider, account, model, access });
      }
      close();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
      setSaving(false);
    }
  }
  const schedule = scheduleOf(draft, zone);
  const next = typeof schedule === "string" ? null : nextRun(schedule, now, zone);
  const preview =
    typeof schedule === "string"
      ? schedule
      : schedule.kind === "interval"
        ? "The first run comes one interval after you save. Runs missed while W Code is closed are not made up."
        : schedule.kind === "webhook"
          ? `Requests run one after the other. Only programs on this computer reach the address, while W Code is open. Whoever has it can start this ${what}.`
          : schedule.kind === "manual"
            ? "It runs when you start it on the Workflows page."
            : next === null
              ? "This time has passed."
              : `Next run ${whenLabel(next, zone, format)} (${relativeLabel(next, now)}). Times are in ${zone}.`;
  // A run in a thread that is already there takes the thread's provider, model and mode.
  const bound = draft.thread ? threads.find((item) => item.id === draft.thread) : undefined;
  const webhook = draft.kind === "webhook";
  const known = projects.some(([id]) => id === draft.project);
  const listed = continuable(threads, draft.project).map((item) => [item.id, item.title] as const);
  const missing = draft.thread && !listed.some(([id]) => id === draft.thread);
  const changeStep = (index: number, patch: Partial<TaskStep>) =>
    edit({ steps: steps!.map((step, i) => (i === index ? { ...step, ...patch } : step)) });
  const prompt = (
    <PromptField
      value={draft.prompt}
      hint={webhook ? requestHint : undefined}
      change={(prompt) => edit({ prompt })}
    />
  );
  const agent = (
    <AgentFields
      value={draft}
      webhook={webhook}
      change={(patch) => {
        follow(false);
        edit(patch);
      }}
    />
  );
  return (
    <Modal label={title} className="wc-confirm pj-action st-dialog" dismissable={false} close={close}>
      <form onSubmit={submit}>
        <div className="wc-confirm-copy">
          <h2>{title}</h2>
          <p>
            {steps
              ? "Each step gives an agent a prompt in a new thread, once the step before it is done."
              : "Each run sends the prompt to an agent in the project, while W Code is open."}
          </p>
        </div>
        <div className="pj-picker-body">
          <label className="st-field">
            <span className="pj-picker-label">Name</span>
            <input
              type="text"
              data-initial-focus
              placeholder="Morning review"
              autoComplete="off"
              maxLength={maxTaskName}
              value={draft.name}
              onChange={(e) => edit({ name: e.target.value })}
            />
          </label>
          {!steps && prompt}
          <div className="st-field">
            <span className="pj-picker-label">Project</span>
            <Select
              label="Project"
              value={draft.project}
              options={known ? projects : [...projects, [draft.project, "Removed project"] as const]}
              onChange={(project) => {
                const start = defaults(project);
                edit({
                  ...(follows
                    ? {
                        ...start,
                        steps: steps?.map(({ prompt }) => ({ ...nextStep(start), prompt })),
                      }
                    : { project }),
                  thread: draft.thread && null,
                });
              }}
            />
          </div>
          {!steps && (
            <div className="st-field">
              <span className="pj-picker-label">Destination</span>
              <div className="st-pair">
                <Select
                  label="Destination"
                  value={draft.thread === undefined ? "new" : "one"}
                  options={destinations}
                  onChange={(kind) => edit({ thread: kind === "one" ? null : undefined })}
                />
                {draft.thread !== undefined && (
                  <Select
                    label="Thread"
                    value={draft.thread ?? ""}
                    options={[
                      ["", "Start one on the first run"],
                      ...listed,
                      ...(missing ? [[draft.thread!, bound?.title ?? "Removed thread"] as const] : []),
                    ]}
                    onChange={(id) => edit({ thread: id || null })}
                  />
                )}
              </div>
              <p className="st-note">
                {draft.thread === undefined
                  ? "Each run starts a new thread."
                  : (draft.thread
                      ? "Each run continues this conversation, in its workspace and with its current model."
                      : "The first run starts a thread. Later runs continue that conversation.") +
                    " A run waits while the thread is busy. Deleting the thread also deletes this task."}
              </p>
            </div>
          )}
          {steps ? (
            <>
              <Step number={1}>
                {prompt}
                {agent}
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
                  <PromptField
                    value={step.prompt}
                    hint="{{previous}} is the last message of the step before, and {{steps.1}} that of step 1."
                    change={(prompt) => changeStep(i, { prompt })}
                  />
                  <AgentFields
                    value={step}
                    webhook={webhook}
                    change={(patch) => {
                      follow(false);
                      changeStep(i, patch);
                    }}
                  />
                </Step>
              ))}
              {steps.length + 1 < maxSteps && (
                <button
                  type="button"
                  className="pref-action"
                  onClick={() => edit({ steps: [...steps, nextStep(steps.at(-1)!)] })}
                >
                  <Plus />
                  Add step
                </button>
              )}
            </>
          ) : bound ? (
            <div className="st-field">
              <span className="pj-picker-label">Permission mode</span>
              <p className="st-note">
                {permissionLabels[bound.access]}, with {accountLabel(accounts, bound)}, as set in the
                thread.
              </p>
              <AccessNote provider={bound.provider} access={bound.access} webhook={webhook} />
            </div>
          ) : (
            agent
          )}
          <div className="st-field">
            <span className="pj-picker-label">Schedule</span>
            <div className="st-when" role="group" aria-label="Schedule">
              <Select
                label="Repeat"
                value={draft.kind}
                options={steps ? workflowKinds : kinds}
                onChange={(kind) =>
                  edit({
                    kind,
                    ...(kind === "webhook" && !draft.prompt.trim() && { prompt: defaultWebhookPrompt }),
                  })
                }
              />
              {draft.kind === "webhook" ? (
                <>
                  <span>up to</span>
                  <input
                    type="text"
                    inputMode="numeric"
                    aria-label="Runs an hour"
                    maxLength={2}
                    value={draft.perHour}
                    onChange={(e) => edit({ perHour: e.target.value })}
                  />
                  <span>runs an hour</span>
                </>
              ) : draft.kind === "interval" ? (
                <>
                  <span>every</span>
                  <input
                    type="text"
                    inputMode="numeric"
                    aria-label="Interval"
                    maxLength={6}
                    value={draft.every}
                    onChange={(e) => edit({ every: e.target.value })}
                  />
                  <Select
                    label="Interval unit"
                    value={draft.unit}
                    options={[
                      ["minutes", "minutes"],
                      ["hours", "hours"],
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
              <div className="st-days" role="group" aria-label="Days">
                {weekdays.map((name, day) => (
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
          {webhook && (
            <>
              <div className="st-field">
                <span className="pj-picker-label">Only when (optional)</span>
                <div className="st-pair">
                  <input
                    type="text"
                    aria-label="Condition field"
                    placeholder="body.action"
                    maxLength={200}
                    value={draft.only}
                    onChange={(e) => edit({ only: e.target.value })}
                  />
                  <input
                    type="text"
                    aria-label="Condition values"
                    placeholder="opened, reopened"
                    maxLength={2000}
                    value={draft.values}
                    onChange={(e) => edit({ values: e.target.value })}
                  />
                </div>
                <p className="st-note">
                  Requests where this field has none of these values start nothing.
                </p>
              </div>
              <div className="st-field">
                <span className="pj-picker-label">Webhook URL</span>
                {props.webhook ? (
                  <WebhookAddress read={props.webhook} />
                ) : (
                  <p className="st-note">The URL appears after you save.</p>
                )}
              </div>
            </>
          )}
          {problem && <p role="alert">{problem}</p>}
        </div>
        <div className="wc-confirm-actions">
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button className="wc-primary" aria-disabled={saving}>
            {(task ? "Save " : "Add ") + what}
          </button>
        </div>
      </form>
    </Modal>
  );
}
