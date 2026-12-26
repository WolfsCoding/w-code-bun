import { useState } from "react";
import { Plus, X } from "@w-code/icons";
import { counted, formatLocale, t } from "../i18n";
import { defaults } from "@w-code/preferences";
import {
  maxSnoozeMinutes,
  maxSnoozePresets,
  resolveSnooze,
  snoozeDays,
  type SnoozeDay,
  type SnoozePreset,
} from "@w-code/preferences/snooze";
import { clock, type TimeFormat } from "../app/time";
import { TextField } from "../ui/TextField";
import { Choice, NumberInput } from "./Controls";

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
        <TextField
          size="sm"
          type="time"
          aria-label={t("Snooze time")}
          value={preset.time}
          onChange={(e) => e.target.value && change({ ...preset, time: e.target.value })}
        />
      </>
    );
  const unit = chosen && preset.minutes % units[chosen] === 0 ? chosen : unitOf(preset.minutes);
  const max = Math.floor(maxSnoozeMinutes / units[unit]);
  return (
    <>
      <When preset={preset} change={change} />
      <NumberInput
        label={t("Snooze amount")}
        value={preset.minutes / units[unit]}
        min={1}
        max={max}
        save={(amount) => change({ kind: "after", minutes: amount * units[unit] })}
      />
      <Choice
        title={t("Snooze unit")}
        options={{ minutes: t("minutes"), hours: t("hours"), days: t("days") }}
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
  return (
    <Choice
      title={t("Snooze until")}
      options={{
        after: t("In"),
        ...Object.fromEntries(snoozeDays.map((day) => [day, t(capital(day))])),
      }}
      value={preset.kind === "after" ? "after" : preset.day}
      select={(value) =>
        change(
          value === "after"
            ? { kind: "after", minutes: 60 }
            : {
                kind: "at",
                day: value as SnoozeDay,
                time: preset.kind === "at" ? preset.time : "09:00",
              },
        )
      }
    />
  );
}

export function SnoozeEditor({
  presets,
  format,
  save,
}: {
  presets: SnoozePreset[];
  format: TimeFormat;
  save: (presets: SnoozePreset[]) => void;
}) {
  const now = new Date();
  const seen = new Set<number>();
  function preview(preset: SnoozePreset) {
    const resolved = resolveSnooze(preset, now);
    if (!resolved) return t("Passed for today");
    if (seen.has(resolved.time)) return t("Same time as an option above");
    seen.add(resolved.time);
    const day = new Date(resolved.time).toLocaleDateString(formatLocale(), { weekday: "short" });
    return translated(resolved.label) + " · " + day + " " + clock(resolved.time, format);
  }
  const used = new Set(presets.map(idOf));
  return (
    <div className="pref-snooze">
      {presets.map((preset, i) => (
        <div
          role="group"
          aria-label={t("Snooze option {n}", { n: i + 1 })}
          className="pref-control"
          key={i}
        >
          <Fields
            preset={preset}
            change={(next) => save(presets.map((old, at) => (at === i ? next : old)))}
          />
          <small>{preview(preset)}</small>
          <button
            aria-label={t("Remove snooze option {n}", { n: i + 1 })}
            data-tip={t("Remove")}
            onClick={() => save(presets.filter((_, at) => at !== i))}
          >
            <X />
          </button>
        </div>
      ))}
      {presets.length < maxSnoozePresets && (
        <button
          className="pref-action"
          onClick={() =>
            save([
              ...presets,
              candidates.find((candidate) => !used.has(idOf(candidate))) ?? {
                kind: "after",
                minutes: 60,
              },
            ])
          }
        >
          <Plus />
          {t("Add option")}
        </button>
      )}
    </div>
  );
}
