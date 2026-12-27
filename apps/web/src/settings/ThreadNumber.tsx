import { useState } from "react";
import { Minus, Plus } from "@w-code/icons";
import { t } from "../i18n";
import { TextField } from "../ui/TextField";

/** Keep partial edits local. Days reject invalid values, snooze durations round and clamp. */
export function ThreadNumber({
  label,
  value,
  max,
  save,
  steps = false,
}: {
  label: string;
  value: number;
  max: number;
  save: (next: number) => void;
  steps?: boolean;
}) {
  const [draft, setDraft] = useState(String(value));
  const [source, setSource] = useState(value);
  if (value !== source) {
    setSource(value);
    setDraft(String(value));
  }
  function commit(by = 0) {
    const amount = draft === "" ? value : Number(draft);
    const next = steps
      ? Math.max(1, Math.min(max, Math.round(amount) + by))
      : Number.isInteger(amount) && amount >= 1 && amount <= max
        ? amount
        : value;
    setDraft(String(next));
    if (value !== next) save(next);
  }
  const input = (
    <TextField
      size="sm"
      type="number"
      aria-label={label}
      min={1}
      max={max}
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => commit()}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) {
          if (event.key === "Escape") event.stopPropagation();
          return;
        }
        if (event.key === "Enter") {
          event.preventDefault();
          commit();
        }
        if (event.key === "Escape" && draft !== String(value)) {
          event.preventDefault();
          event.stopPropagation();
          setDraft(String(value));
        }
      }}
    />
  );
  if (!steps) return input;
  return (
    <div className="pref-duration">
      <button
        aria-label={t("Decrease")}
        disabled={value <= 1}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => commit(-1)}
      >
        <Minus />
      </button>
      {input}
      <button
        aria-label={t("Increase")}
        disabled={value >= max}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => commit(1)}
      >
        <Plus />
      </button>
    </div>
  );
}
