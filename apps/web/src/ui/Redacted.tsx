import { useState } from "react";
import { t } from "../i18n";
import "./controls.css";

const letters = "abcdefghjkmnpqrstuvwxyz23456789";
/** Other letters of the same length, so that nobody can read the blur. */
export const redacted = (text: string) =>
  Array.from(text, (char, i) =>
    /[@._-]/.test(char) ? char : letters[(text.length * 7 + i * 13) % letters.length],
  ).join("");

/** Text such as an email address that shows only after a click, after T3 Code's RedactedSensitiveText. */
export function Redacted({ label, text }: { label: string; text: string }) {
  const [shown, show] = useState(false);
  return (
    <button
      type="button"
      className="wc-redacted"
      aria-label={label}
      aria-pressed={shown}
      data-tip={shown ? t("Click to hide") : t("Click to reveal")}
      onClick={() => show(!shown)}
    >
      {shown ? text : redacted(text)}
    </button>
  );
}
