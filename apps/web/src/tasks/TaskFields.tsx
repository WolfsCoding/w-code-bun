import { useEffect, useState } from "react";
import { ChevronDown, MessageSquare, Check, Ellipsis } from "@w-code/icons";
import type { TaskThread } from "@w-code/contracts";
import { defaultOpenedPrompt, defaultWebhookPrompt } from "@w-code/tasks/template";
import { onOpened } from "@w-code/tasks/schedule";
import { t } from "../i18n";
import { Button } from "../ui/Button";
import { MenuButton } from "../ui/MenuButton";
import { Popover } from "../ui/popover";
import { Select } from "../ui/Select";
import { SearchField, TextField } from "../ui/TextField";
import { Switch } from "../ui/Switch";
import { continuable, dateTimeLocal, weekdays, zoneLabel, type Draft } from "./model";

type Props = { draft: Draft; edit: (patch: Partial<Draft>) => void };

function ThreadPicker({ draft, edit, threads }: Props & { threads: TaskThread[] }) {
  const [anchor, open] = useState<HTMLElement>();
  const [search, query] = useState("");
  const [at, move] = useState(0);
  const close = () => open(undefined);
  const choices = continuable(threads, draft.project);
  const current = draft.thread
    ? threads.find((thread) => thread.id === draft.thread)?.title ||
      t("Thread {id}", { id: draft.thread })
    : t("Started by the first run");
  const rows = [{ id: "", title: t("Started by the first run") }, ...choices].filter((item) =>
    item.title.toLowerCase().includes(search.trim().toLowerCase()),
  );
  function pick(id: string) {
    edit({
      thread: id || null,
      ...(!id && draft.thread && !draft.start && { start: { kind: "worktree", fromRemote: true } }),
    });
    close();
  }
  useEffect(() => {
    anchor?.parentElement
      ?.querySelector('[role="option"][data-active]')
      ?.scrollIntoView({ block: "nearest" });
  }, [at, anchor]);
  return (
    <div>
      <Button
        variant="outline"
        aria-haspopup="dialog"
        aria-expanded={!!anchor}
        className="st-destination"
        aria-label={t("Destination thread")}
        onClick={(e) => {
          open(e.currentTarget);
          query("");
          move(0);
        }}
      >
        <MessageSquare />
        <span dir="auto" className="clip fill">
          {current}
        </span>
        <ChevronDown />
      </Button>
      {anchor && (
        <Popover
          anchor={anchor}
          align="start"
          label={t("Destination thread")}
          className="st-threads"
          onClose={close}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") move(Math.max(0, Math.min(rows.length - 1, at + 1)));
            else if (e.key === "ArrowUp") move(Math.max(0, at - 1));
            else if (e.key === "Enter" && rows[at]) pick(rows[at].id);
            else return;
            e.preventDefault();
          }}
        >
          <SearchField
            aria-label={t("Search threads")}
            placeholder={t("Search all threads...")}
            value={search}
            onChange={(e) => {
              query(e.target.value);
              move(0);
            }}
          />
          <div role="listbox" aria-label={t("Destination thread")}>
            {rows.map(({ id, title }, index) => (
              <button
                type="button"
                key={id}
                role="option"
                aria-selected={id === (draft.thread ?? "")}
                data-active={index === at || undefined}
                onPointerMove={() => move(index)}
                onClick={() => pick(id)}
              >
                <span className="clip fill" dir="auto">
                  {title || t("Untitled thread")}
                </span>
                {id === (draft.thread ?? "") && <Check />}
              </button>
            ))}
            {!rows.length && <p>{t("No threads found.")}</p>}
          </div>
        </Popover>
      )}
    </div>
  );
}

export function Destination({ draft, edit, threads }: Props & { threads: TaskThread[] }) {
  const { thread, fresh, sendMode } = draft;
  const detail =
    thread === undefined
      ? t("Each run starts a new thread with the workspace and model below.")
      : thread === null
        ? fresh
          ? t(
              "The first run starts a thread with the workspace and model below. Later runs post there, each in a fresh session without earlier runs' context.",
            )
          : t(
              "The first run starts a thread with the workspace and model below. Later runs continue that conversation.",
            )
        : fresh
          ? t("Each run starts a fresh session in this thread, without earlier runs' context.")
          : t("Each run continues this conversation, in its workspace and with its current model.");
  return (
    <>
      <div className="st-field">
        <span className="pj-picker-label">{t("Destination")}</span>
        <Select
          label={t("Destination")}
          value={thread === undefined ? "new" : fresh ? "fresh" : "one"}
          options={[
            ["new", t("New thread each run")],
            ["one", t("One thread, continuing the conversation")],
            ["fresh", t("One thread, fresh session each run")],
          ]}
          onChange={(mode) =>
            edit({
              thread: mode === "new" ? undefined : (thread ?? null),
              fresh: mode === "fresh" || undefined,
              ...(mode === "new" &&
                thread &&
                !draft.start && { start: { kind: "worktree", fromRemote: true } }),
            })
          }
        />
        {thread !== undefined && <ThreadPicker {...{ draft, edit, threads }} />}
        <p className="st-note">{detail}</p>
        {thread !== undefined && (
          <p className="st-note">{t("Deleting the thread also deletes this task.")}</p>
        )}
      </div>
      {thread !== undefined && !fresh && (
        <div className="st-field">
          <span className="pj-picker-label">{t("Delivery")}</span>
          <Select
            label={t("Delivery")}
            value={sendMode ?? "queue"}
            options={[
              ["queue", t("Queue")],
              ["auto", t("Steer or start")],
            ]}
            onChange={(sendMode) => edit({ sendMode })}
          />
          <p className="st-note">
            {sendMode === "auto"
              ? t(
                  "Steers the current turn when it can take new input. Otherwise works like Queue, which starts a new turn when the thread is idle.",
                )
              : t("Waits for the current turn to finish, then starts a new turn.")}
          </p>
        </div>
      )}
    </>
  );
}

export function ScheduleFields({ draft, edit, zone }: Props & { zone: string }) {
  const { kind, time, days, every } = draft;
  const names = weekdays();
  const fixed = kind === "daily" || kind === "weekly";
  const dayList = kind === "daily" ? [0, 1, 2, 3, 4, 5, 6] : days;
  const modes = [
    ["weekly", t("At a time")],
    ["once", t("Once")],
    ["interval", t("Every interval")],
    ["webhook", t("On webhook")],
  ] as const;
  const other = [
    ["issues", t("On new issues")],
    ["pulls", t("On new pull requests")],
    ["manual", t("Only by hand")],
  ] as const;
  function choose(next: Draft["kind"]) {
    if (next === kind || (fixed && next === "weekly")) return;
    const patch: Partial<Draft> = { kind: next };
    if (next === "once" && !draft.runAt) {
      const date = new Date();
      const savedAt =
        date.getTime() +
        3600000 -
        date.getMinutes() * 60000 -
        date.getSeconds() * 1000 -
        date.getMilliseconds();
      Object.assign(patch, { runAt: dateTimeLocal(savedAt), savedAt });
    }
    if (!draft.prompt.trim()) {
      if (next === "webhook") patch.prompt = defaultWebhookPrompt;
      if (onOpened({ kind: next })) patch.prompt = defaultOpenedPrompt;
    }
    edit(patch);
  }
  const pad = (n: number) => String(n).padStart(2, "0");
  const current = other.find(([type]) => type === kind);
  return (
    <div className="st-schedule">
      <div className="st-line">
        <span className="pj-picker-label">{t("Schedule")}</span>
        <div className="st-toggle" role="group" aria-label={t("Schedule type")}>
          {modes.map(([type, label]) => (
            <button
              type="button"
              key={type}
              aria-pressed={kind === type || (fixed && type === "weekly")}
              onClick={() => choose(type)}
            >
              {label}
            </button>
          ))}
          <MenuButton
            size="icon-xs"
            variant="ghost"
            label={t("More schedules")}
            aria-label={t("More schedules")}
            aria-pressed={!!current}
            items={other.map(([type, label]) => ({ label, action: () => choose(type) }))}
          >
            <Ellipsis />
          </MenuButton>
        </div>
      </div>
      {current && <strong>{current[1]}</strong>}
      {fixed && (
        <div className="st-time">
          <label>
            {t("Run at")}
            <TextField
              type="time"
              required
              value={Number.isFinite(time.hour) ? pad(time.hour) + ":" + pad(time.minute) : ""}
              onChange={(e) => {
                const [hour, minute] = e.target.value.split(":").map(Number);
                edit({ time: { hour: e.target.value ? hour : NaN, minute } });
              }}
            />
          </label>
          <small data-tip={zone} translate="no">
            {zoneLabel(zone)}
          </small>
          <small>{t("on")}</small>
          <div className="st-toggle st-week" role="group" aria-label={t("Days to run")}>
            {[1, 2, 3, 4, 5, 6, 0].map((day) => (
              <button
                key={day}
                type="button"
                aria-label={names[day]}
                aria-pressed={dayList.includes(day)}
                onClick={() => {
                  const next = dayList.includes(day)
                    ? dayList.filter((d) => d !== day)
                    : [...dayList, day].sort();
                  if (next.length) edit({ kind: next.length === 7 ? "daily" : "weekly", days: next });
                }}
              >
                {names[day].slice(0, 2)}
              </button>
            ))}
          </div>
        </div>
      )}
      {kind === "once" && (
        <div className="st-time">
          <label>
            {t("Run on")}
            <TextField
              type="datetime-local"
              value={draft.runAt ?? ""}
              onChange={(e) => edit({ runAt: e.target.value })}
            />
          </label>
        </div>
      )}
      {kind === "interval" && (
        <div className="st-time">
          <label>
            {t("Run every")}
            <TextField
              type="number"
              step="any"
              min={1}
              value={every}
              onChange={(e) => edit({ every: e.target.value })}
            />
          </label>
          <small>{+every === 1 ? t("minute") : t("minutes")}</small>
        </div>
      )}
      {(kind === "webhook" || onOpened(draft)) && (
        <div className="st-time">
          <label>
            {t("Runs an hour")}
            <TextField
              inputMode="numeric"
              maxLength={2}
              value={draft.perHour}
              onChange={(e) => edit({ perHour: e.target.value })}
            />
          </label>
        </div>
      )}
    </div>
  );
}

export function Enabled({ draft, edit }: Props) {
  return (
    <div className="st-line">
      <div>
        <span className="pj-picker-label">{t("Enabled")}</span>
        <p className="st-note">{t("Disabled tasks stay saved but do not run.")}</p>
      </div>
      <Switch label={t("Enabled")} checked={draft.enabled} onChange={(enabled) => edit({ enabled })} />
    </div>
  );
}
