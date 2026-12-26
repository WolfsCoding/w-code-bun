// Follows T3 Code's CustomSnoozeDialog.
import { useId, useState } from "react";
import { Settings2 } from "@w-code/icons";
import { inputDate, inputTime, snoozeAt, snoozeFor } from "@w-code/preferences/snooze";
import { DialogActions, DialogButton, Modal } from "../ui/dialogs";
import { Segments } from "../ui/Segments";
import { Select } from "../ui/Select";
import { TextField } from "../ui/TextField";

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
          <Segments
            fill
            label="Schedule type"
            value={mode}
            options={[
              ["date", "Date and time"],
              ["duration", "Duration"],
            ]}
            onChange={(next) => {
              choose(next);
              setError("");
            }}
          />
          {mode === "date" ? (
            <div className="th-snooze-fields">
              <label>
                Date
                <TextField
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
                <TextField
                  type="time"
                  value={time}
                  onChange={(e) => setTime(e.target.value)}
                  {...invalid}
                />
              </label>
            </div>
          ) : (
            <div className="th-snooze-fields">
              <label>
                Snooze for
                <TextField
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
        <DialogActions>
          <DialogButton
            variant="muted"
            className="th-snooze-options"
            onClick={() => {
              close();
              editOptions();
            }}
          >
            <Settings2 />
            Edit snooze options
          </DialogButton>
          <DialogButton onClick={close}>Cancel</DialogButton>
          <DialogButton type="submit" variant="primary">
            Snooze
          </DialogButton>
        </DialogActions>
      </form>
    </Modal>
  );
}
