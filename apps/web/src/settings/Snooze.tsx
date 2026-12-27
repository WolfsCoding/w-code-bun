import { useEffect, useState } from "react";
import { Plus, X } from "@w-code/icons";
import { counted, formatLocale, t } from "../i18n";
import { defaults } from "@w-code/preferences";
import {
  maxSnoozeMinutes,
  maxSnoozePresets,
  resolveSnooze,
  snoozeDays,
  snoozeOptions,
  type SnoozeDay,
  type SnoozePreset,
} from "@w-code/preferences/snooze";
import { clock, type TimeFormat } from "../app/time";
import { TextField } from "../ui/TextField";
import { Choice } from "./Controls";
import { ThreadNumber } from "./ThreadNumber";

const units = { minutes: 1, hours: 60, days: 1440 };
type Unit = keyof typeof units;
const unitOf = (minutes: number): Unit =>
  minutes % units.days === 0 ? "days" : minutes % units.hours === 0 ? "hours" : "minutes";
const capital = (text: string) => text[0].toUpperCase() + text.slice(1);
/** The label of `resolveSnooze` in the chosen language. */
function translated(label: string) {
  const [, amount, unit] = /^In (\d+) (day|hour|minute)/.exec(label) ?? [];
  if (unit === "day") return counted(+amount, "In {count} day", "In {count} days");
  if (unit === "hour") return counted(+amount, "In {count} hour", "In {count} hours");
  if (unit) return counted(+amount, "In {count} minute", "In {count} minutes");
  return t(label);
}

// Offered in order when adding, skipping any already in the list.
const candidates: SnoozePreset[] = [
  ...defaults.snoozePresets,
  { kind: "after", minutes: 30 },
  { kind: "at", day: "saturday", time: "09:00" },
  { kind: "after", minutes: 1440 },
];
const idOf = (preset: SnoozePreset) =>
  preset.kind === "after" ? String(preset.minutes) : preset.day + preset.time;

function Fields({ preset, change }: { preset: SnoozePreset; change: (preset: SnoozePreset) => void }) {
  // Keep the unit the user picked. 60 minutes and 1 hour are the same preset.
  const [chosen, choose] = useState<Unit>();
  if (preset.kind === "at")
    return (
      <>
        <When preset={preset} change={change} />
        <span>{t("at")}</span>
        <TextField
          size="sm"
          type="time"
          aria-label={t("Time")}
          value={preset.time}
          onChange={(e) => e.target.value && change({ ...preset, time: e.target.value })}
        />
      </>
    );
  const unit = chosen && preset.minutes % units[chosen] === 0 ? chosen : unitOf(preset.minutes);
  const max = Math.floor(maxSnoozeMinutes / units[unit]);
  const amount = preset.minutes / units[unit];
  return (
    <>
      <When preset={preset} change={change} />
      <ThreadNumber
        steps
        label={t("Amount")}
        value={amount}
        max={max}
        save={(amount) => change({ kind: "after", minutes: amount * units[unit] })}
      />
      <Choice
        hideIndicator
        title={t("Unit")}
        options={{
          minutes: t(amount === 1 ? "minute" : "minutes"),
          hours: t(amount === 1 ? "hour" : "hours"),
          days: t(amount === 1 ? "day" : "days"),
        }}
        value={unit}
        select={(value) => {
          const next = value as Unit;
          choose(next);
          const amount = Math.min(preset.minutes / units[unit], maxSnoozeMinutes / units[next]);
          change({ kind: "after", minutes: amount * units[next] });
        }}
      />
    </>
  );
}
function When({ preset, change }: { preset: SnoozePreset; change: (preset: SnoozePreset) => void }) {
  const [memory, remember] = useState({ minutes: 60, time: "09:00" });
  return (
    <Choice
      hideIndicator
      title={t("When")}
      options={{
        after: t("In"),
        ...Object.fromEntries(snoozeDays.map((day) => [day, t(capital(day))])),
      }}
      value={preset.kind === "after" ? "after" : preset.day}
      select={(value) => {
        remember(
          preset.kind === "after"
            ? { ...memory, minutes: preset.minutes }
            : { ...memory, time: preset.time },
        );
        change(
          value === "after"
            ? { kind: "after", minutes: memory.minutes }
            : {
                kind: "at",
                day: value as SnoozeDay,
                time: preset.kind === "at" ? preset.time : memory.time,
              },
        );
      }}
    />
  );
}

export function sameSnoozes(a: SnoozePreset[], b: SnoozePreset[]) {
  return a.map(idOf).sort().join() === b.map(idOf).sort().join();
}

type Row = { key: number; preset: SnoozePreset };
const sorted = (rows: Row[], now: Date) => {
  const time = ({ preset }: Row) => resolveSnooze(preset, now)?.time ?? Infinity;
  return rows.toSorted((a, b) => time(a) - time(b));
};

export function SnoozeEditor({
  presets,
  format,
  save,
}: {
  presets: SnoozePreset[];
  format: TimeFormat;
  save: (presets: SnoozePreset[]) => void;
}) {
  const [minute, tick] = useState(() => Math.floor(Date.now() / 60000));
  useEffect(() => {
    const timer = setTimeout(() => tick(Math.floor(Date.now() / 60000)), 60000 - (Date.now() % 60000));
    return () => clearTimeout(timer);
  }, [minute]);
  const now = new Date(minute * 60000);
  const initial = () =>
    sorted(
      presets.map((preset, key) => ({ preset, key })),
      now,
    );
  const [rows, setRows] = useState(initial);
  const [nextKey, advance] = useState(presets.length);
  // Settings replays pending writes. Only resets, failed writes or external edits
  // have different contents. Sorting is local and never writes a preference.
  if (
    !sameSnoozes(
      presets,
      rows.map((row) => row.preset),
    )
  ) {
    setRows(initial().map((row, i) => ({ ...row, key: nextKey + i })));
    advance(nextKey + presets.length);
  }
  function write(next: Row[]) {
    setRows(next);
    save(next.map((row) => row.preset));
  }
  const seen = new Set<number>();
  const used = new Set<string>();
  function preview(preset: SnoozePreset) {
    const resolved = resolveSnooze(preset, now);
    const duplicate = used.has(idOf(preset));
    used.add(idOf(preset));
    if (!resolved) return t("Passed for today");
    if (duplicate) return t("Duplicate of an option above");
    if (seen.has(resolved.time)) return t("Same time as an option above");
    seen.add(resolved.time);
    const day = new Date(resolved.time).toLocaleDateString(formatLocale(), { weekday: "short" });
    return (
      <>
        <span>{translated(resolved.label)}</span> {day} {clock(resolved.time, format)}
      </>
    );
  }
  const menu = snoozeOptions(
    now,
    rows.map((row) => row.preset),
    (time) => clock(time, format),
  );
  const full = rows.length >= maxSnoozePresets;
  function add() {
    const preset = candidates.find((item) => !used.has(idOf(item))) ?? candidates[0];
    write([...rows, { key: nextKey, preset }]);
    advance(nextKey + 1);
  }
  return (
    <div
      className="pref-snooze"
      onBlur={(e) => {
        const list = e.currentTarget;
        if (list.contains(e.relatedTarget)) return;
        queueMicrotask(() => {
          if (list.isConnected && !list.contains(document.activeElement))
            setRows((current) => sorted(current, now));
        });
      }}
    >
      {rows.map(({ key, preset }, i) => (
        <div
          role="group"
          aria-label={t("Snooze option {n}", { n: i + 1 })}
          className="pref-control"
          key={key}
        >
          <Fields
            preset={preset}
            change={(next) => write(rows.map((row) => (row.key === key ? { key, preset: next } : row)))}
          />
          <small>{preview(preset)}</small>
          <button
            aria-label={t("Remove snooze option {n}", { n: i + 1 })}
            data-tip={t("Remove")}
            onClick={() => write(rows.filter((row) => row.key !== key))}
          >
            <X />
          </button>
        </div>
      ))}
      <small>
        {menu.length
          ? t("Menu now: {options}", { options: menu.map(([name]) => translated(name)).join(" · ") })
          : t("Menus offer only Custom…")}
      </small>
      <div>
        <button
          className="pref-action"
          aria-disabled={full || undefined}
          onClick={full ? undefined : add}
        >
          <Plus />
          {t("Add option")}
        </button>
        {full && <small>{t("Up to {count} options", { count: maxSnoozePresets })}</small>}
      </div>
    </div>
  );
}
