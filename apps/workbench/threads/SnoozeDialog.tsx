// Follows T3 Code's CustomSnoozeDialog.
import { useId, useState } from "react";
import { Settings2 } from "lucide-react";
import { inputDate, inputTime, snoozeAt, snoozeFor } from "../../../packages/preferences/snooze";
import { Modal } from "../ui/dialogs";
import { Select } from "../ui/Select";

const units = { minutes: 1, hours: 60, days: 1440 };

export function SnoozeDialog({
  snooze,
  editOptions,
  close,
}: {
  snooze: (until: number) => void;
  /** Opens the settings of the snooze menu. */
  editOptions: () => void;
  close: () => void;
}) {
  const descriptionId = useId();
  const errorId = useId();
  const [initial] = useState(() => new Date(Date.now() + 3600000));
  const [mode, choose] = useState<"date" | "duration">("date");
  const [date, setDate] = useState(() => inputDate(initial));
  const [time, setTime] = useState(() => inputTime(initial));
  const [amount, setAmount] = useState("2");
  const [unit, setUnit] = useState<keyof typeof units>("hours");
  const [error, setError] = useState("");
  const invalid = error ? { "aria-invalid": true, "aria-describedby": errorId } : {};
  return (
    <Modal
      label="Custom snooze"
      className="wc-confirm th-group"
      descriptionId={descriptionId}
      close={close}
    >
      <form
        noValidate
        onChange={() => setError("")}
        onSubmit={(e) => {
          e.preventDefault();
          const now = new Date();
          const until =
            mode === "date"
              ? snoozeAt(date, time, now)
              : snoozeFor(parseFloat(amount), units[unit], now);
          if (!until)
            return setError(
              mode === "date"
                ? "Choose a valid date and time in the future."
                : "Enter a positive duration.",
            );
          snooze(until);
          close();
        }}
      >
        <div className="wc-confirm-copy">
          <h2>Custom snooze</h2>
          <p id={descriptionId}>Choose when snoozed threads return to your inbox.</p>
        </div>
        <div className="th-group-body">
          <div className="th-snooze-mode" role="group" aria-label="Schedule type">
            {(["date", "duration"] as const).map((key) => (
              <button
                key={key}
                type="button"
                aria-pressed={key === mode}
                onClick={() => {
                  choose(key);
                  setError("");
                }}
              >
                {key === "date" ? "Date and time" : "Duration"}
              </button>
            ))}
          </div>
          {mode === "date" ? (
            <div className="th-snooze-fields">
              <label>
                Date
                <input
                  data-initial-focus
                  type="date"
                  min={inputDate(new Date())}
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  {...invalid}
                />
              </label>
              <label>
                Time
                <input type="time" value={time} onChange={(e) => setTime(e.target.value)} {...invalid} />
              </label>
            </div>
          ) : (
            <div className="th-snooze-fields">
              <label>
                Snooze for
                <input
                  type="number"
                  min={0}
                  step="any"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  {...invalid}
                />
              </label>
              <div>
                Unit
                <Select
                  label="Unit"
                  value={unit}
                  options={[
                    ["minutes", "Minutes"],
                    ["hours", "Hours"],
                    ["days", "Days"],
                  ]}
                  onChange={(value) => {
                    setUnit(value);
                    setError("");
                  }}
                />
              </div>
            </div>
          )}
          {error && (
            <p role="alert" className="th-error" id={errorId}>
              {error}
            </p>
          )}
        </div>
        <div className="wc-confirm-actions">
          <button
            type="button"
            className="th-snooze-options"
            onClick={() => {
              close();
              editOptions();
            }}
          >
            <Settings2 />
            Edit snooze options
          </button>
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="wc-primary">
            Snooze
          </button>
        </div>
      </form>
    </Modal>
  );
}
