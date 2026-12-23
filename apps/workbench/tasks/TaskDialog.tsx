// Follows the task dialog of T3 Code's ScheduledTasksSettings.
import { useState, type FormEvent } from "react";
import { TriangleAlert } from "lucide-react";
import type { Info, Provider, Thread } from "../../../packages/protocol";
import { maxTaskName, maxTaskPrompt, type TaskSettings } from "../../../packages/tasks";
import { nextRun, type TimeOfDay } from "../../../packages/tasks/schedule";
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
  relativeLabel,
  scheduleOf,
  settingsOf,
  weekdays,
  whenLabel,
  type Day,
  type Draft,
} from "./model";

const numbered = (count: number, first: number, label: (value: number) => string = String) =>
  Array.from({ length: count }, (_, i) => [String(first + i), label(first + i)] as const);
const kinds = [
  ["daily", "Every day"],
  ["weekly", "On chosen days"],
  ["interval", "At an interval"],
  ["once", "Once"],
] as const;
const providerNames = { codex: "Codex", claude: "Claude Code" };
const destinations = [
  ["new", "New thread each run"],
  ["one", "One thread, continuing the conversation"],
] as const;

type Agent = Pick<TaskSettings, "provider" | "model" | "access">;
/** What a permission mode means for a run that nobody watches. */
function AccessNote({ provider, access }: Omit<Agent, "model">) {
  return access === "full-access" ? (
    <p className="st-warning" role="note">
      <TriangleAlert />
      <span>
        Full access runs commands and changes files without asking. Nobody is watching when a scheduled
        run starts, so only use it for a prompt you would run unattended. The run also gets the MCP
        servers that are on for this project.
      </span>
    </p>
  ) : (
    <p className="st-note">
      {permissionOptions(provider).find((item) => item.mode === access)?.description}
      {provider === "claude" && " A run that has to ask waits in its thread until you answer."}
    </p>
  );
}
type AgentProps = {
  value: Agent;
  providers: Info["providers"];
  change: (patch: Partial<Agent>) => void;
};
function AgentFields({ value: { provider, model, access }, providers, change }: AgentProps) {
  return (
    <>
      <div className="st-pair">
        <div className="st-field">
          <span className="pj-picker-label">Provider</span>
          <Select<Provider>
            label="Provider"
            value={provider}
            options={(["codex", "claude"] as const).map((id) => [
              id,
              providerNames[id] + (providers[id] ? "" : " (not installed)"),
            ])}
            onChange={(provider) => change({ provider, model: "" })}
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
            suggestions={models[provider]}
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
        <AccessNote {...{ provider, access }} />
      </div>
    </>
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

type Start = Pick<TaskSettings, "project" | "provider" | "model" | "access">;
type Props = {
  /** The task to edit, or undefined for a new one. */
  task?: TaskSettings;
  /** Every project a task can run in, by id. */
  projects: (readonly [id: string, name: string])[];
  providers: Info["providers"];
  /** The threads the workbench holds, which a task can continue. */
  threads: Thread[];
  /** What a new task in this project starts with. */
  defaults: (project: string) => Start;
  /** The time zone the host counts daily and weekly runs in. */
  zone: string;
  format: TimeFormat;
  save: (task: TaskSettings) => Promise<unknown>;
  close: () => void;
};
export function TaskDialog(props: Props) {
  const { task, projects, providers, threads, defaults, zone, format, save, close } = props;
  const [now] = useState(Date.now);
  const [draft, setDraft] = useState<Draft>(() =>
    task ? draftOf(task, now, zone) : newDraft(defaults(projects[0]?.[0] ?? ""), now, zone),
  );
  // A new task takes its project's permission mode and model until the user picks their own.
  const [follows, follow] = useState(!task);
  const [problem, setProblem] = useState<string>();
  const [saving, setSaving] = useState(false);
  const title = task ? "Edit scheduled task" : "Add scheduled task";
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
      const agent = bound && { provider: bound.provider, model: bound.model, access: bound.access };
      await save({ ...settings, ...agent });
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
        : next === null
          ? "This time has passed."
          : `Next run ${whenLabel(next, zone, format)} (${relativeLabel(next, now)}). Times are in ${zone}.`;
  // A run in a thread that is already there takes the thread's provider, model and mode.
  const bound = draft.thread ? threads.find((item) => item.id === draft.thread) : undefined;
  const known = projects.some(([id]) => id === draft.project);
  const listed = continuable(threads, draft.project).map((item) => [item.id, item.title] as const);
  const missing = draft.thread && !listed.some(([id]) => id === draft.thread);
  return (
    <Modal label={title} className="wc-confirm pj-action st-dialog" dismissable={false} close={close}>
      <form onSubmit={submit}>
        <div className="wc-confirm-copy">
          <h2>{title}</h2>
          <p>Each run sends the prompt to an agent in the project, while W Code is open.</p>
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
          <label className="st-field">
            <span className="pj-picker-label">Prompt</span>
            <textarea
              placeholder="What the agent should do on every run"
              rows={4}
              maxLength={maxTaskPrompt}
              value={draft.prompt}
              onChange={(e) => edit({ prompt: e.target.value })}
            />
          </label>
          <div className="st-field">
            <span className="pj-picker-label">Project</span>
            <Select
              label="Project"
              value={draft.project}
              options={known ? projects : [...projects, [draft.project, "Removed project"] as const]}
              onChange={(project) =>
                edit({ ...(follows ? defaults(project) : { project }), thread: draft.thread && null })
              }
            />
          </div>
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
          {bound ? (
            <div className="st-field">
              <span className="pj-picker-label">Permission mode</span>
              <p className="st-note">
                {permissionLabels[bound.access]}, with {providerNames[bound.provider]}, as set in the
                thread.
              </p>
              <AccessNote {...bound} />
            </div>
          ) : (
            <AgentFields
              value={draft}
              providers={providers}
              change={(patch) => {
                follow(false);
                edit(patch);
              }}
            />
          )}
          <div className="st-field">
            <span className="pj-picker-label">Schedule</span>
            <div className="st-when" role="group" aria-label="Schedule">
              <Select
                label="Repeat"
                value={draft.kind}
                options={kinds}
                onChange={(kind) => edit({ kind })}
              />
              {draft.kind === "interval" ? (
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
              ) : (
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
          {problem && <p role="alert">{problem}</p>}
        </div>
        <div className="wc-confirm-actions">
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button className="wc-primary" aria-disabled={saving}>
            {task ? "Save task" : "Add task"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
