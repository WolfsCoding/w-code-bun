import type { ComponentProps } from "react";
import { chordKeys, shortcutText } from "./shortcut";
import { TextField } from "./TextField";

/** A shortcut with a badge for each key. A space separates the chords of "Ctrl+K Ctrl+I". */
export const Keys = ({ keys, ...props }: { keys: string } & ComponentProps<"span">) =>
  keys && (
    <span {...props} className="wc-keys">
      {keys.split(" ").map((chord, i) => (
        <span key={i}>
          {chordKeys(chord).map((key, i) => (
            <kbd key={i}>{key}</kbd>
          ))}
        </span>
      ))}
    </span>
  );

type KeyFieldProps = ComponentProps<typeof TextField> & {
  keys: string;
  /** Words for a shortcut that is no chord. */
  label?: string;
};
/** A box that records a shortcut and shows its keys. */
export const KeyField = ({ keys, label, ...props }: KeyFieldProps) => (
  <span className="wc-key-field">
    <TextField {...props} readOnly value={label ?? shortcutText(keys)} />
    {!label && <Keys keys={keys} aria-hidden />}
  </span>
);
