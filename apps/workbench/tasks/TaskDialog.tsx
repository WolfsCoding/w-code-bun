// Follows the task dialog of T3 Code's ScheduledTasksSettings.
import { useState, type FormEvent } from "react";
import { TriangleAlert } from "lucide-react";
import { accountId, accountName, refOf } from "../../../packages/agents/accounts";
import { heldAccess } from "../../../packages/agents/providers";
import { isTextProvider } from "../../../packages/preferences";
import { maxTaskName, maxTaskPrompt, type TaskSettings } from "../../../packages/tasks";
import { nextRun, type TimeOfDay } from "../../../packages/tasks/schedule";
import { accountLabel, findAccount, useAccounts } from "../accounts";
import { permissionOptions } from "../chat/permissions";
import { Modal } from "../dialogs";
import { models } from "../settings/Controls";
import { clock, type TimeFormat } from "../time";
import { Select, SuggestInput } from "../ui/Select";
import {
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
  type Start,
} from "./model";

const numbered = (count: number, first: number, label: (value: number) => string = String) =>
  Array.from({ length: count }, (_, i) => [String(first + i), label(first + i)] as const);
const kinds = [
  ["daily", "Every day"],
  ["weekly", "On chosen days"],
  ["interval", "At an interval"],
  ["once", "Once"],
] as const;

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
  /** Every project a task can run in, by id. */
  projects: (readonly [id: string, name: string])[];
  /** What a new task in this project starts with. */
  defaults: (project: string) => Start;
  /** The time zone the host counts daily and weekly runs in. */
  zone: string;
  format: TimeFormat;
  save: (task: TaskSettings) => Promise<unknown>;
  close: () => void;
};
export function TaskDialog({ task, projects, defaults, zone, format, save, close }: Props) {
  const accounts = useAccounts();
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
      await save(settings);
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
  const modes = permissionOptions(draft.provider);
  const mode = modes.find((item) => item.mode === draft.access);
  const unattended = draft.access === "full-access";
  const known = projects.some(([id]) => id === draft.project);
  return (
    <Modal label={title} className="wc-confirm pj-action st-dialog" dismissable={false} close={close}>
      <form onSubmit={submit}>
        <div className="wc-confirm-copy">
          <h2>{title}</h2>
          <p>Each run starts a new thread in the project and sends the prompt, while W Code is open.</p>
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
              onChange={(project) => edit(follows ? defaults(project) : { project })}
            />
          </div>
          <div className="st-pair">
            <div className="st-field">
              <span className="pj-picker-label">Provider</span>
              <Select
                label="Provider"
                value={accountId(draft)}
                options={[
                  ...accounts
                    .filter(({ id, enabled }) => enabled || id === accountId(draft))
                    .map(
                      (account) =>
                        [
                          account.id,
                          accountName(account) +
                            (account.ready ? "" : account.enabled ? " (not installed)" : " (off)"),
                        ] as const,
                    ),
                  ...(findAccount(accounts, draft)
                    ? []
                    : [[accountId(draft), accountLabel(accounts, draft)] as const]),
                ]}
                onChange={(id) => {
                  const account = accounts.find((item) => item.id === id);
                  if (!account) return;
                  follow(false);
                  const { provider } = account;
                  const access = heldAccess(provider, draft.access);
                  edit({ account: undefined, ...refOf(account), access, model: "" });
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
                value={draft.model}
                suggestions={isTextProvider(draft.provider) ? models[draft.provider] : []}
                onValue={(model) => {
                  follow(false);
                  edit({ model });
                }}
              />
            </div>
          </div>
          <div className="st-field">
            <span className="pj-picker-label">Permission mode</span>
            <Select
              label="Permission mode"
              value={draft.access}
              options={modes.map((item) => [item.mode, item.label] as const)}
              onChange={(access) => {
                follow(false);
                edit({ access });
              }}
            />
            {unattended ? (
              <p className="st-warning" role="note">
                <TriangleAlert />
                <span>
                  Full access runs commands and changes files without asking. Nobody is watching when a
                  scheduled run starts, so only use it for a prompt you would run unattended. The run
                  also gets the MCP servers that are on for this project.
                </span>
              </p>
            ) : (
              <p className="st-note">
                {mode?.description}
                {draft.provider !== "codex" &&
                  " A run that has to ask waits in its thread until you answer."}
              </p>
            )}
          </div>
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
