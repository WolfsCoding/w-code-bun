import { useRef, useState } from "react";
import { X } from "@w-code/icons";
import { accelerator, keyPairs, taken } from "@w-code/snapshots";
import { chord, type Bindings } from "@w-code/preferences/keymap";
import { call } from "../app/api";
import { shortcutText } from "../ui/shortcut";
import { TextField } from "../ui/TextField";
import "./hotkeys.css";

const pairOf: Record<string, string> = { Shift: "Shift+Shift", Control: "Ctrl+Ctrl", Alt: "Alt+Alt" };

/** Records a global shortcut: a key with modifiers, or with `pairs` also both keys of one modifier. */
export function SnapShotKey({
  title,
  value,
  pairs,
  bindings,
  save,
}: {
  title: string;
  value: string;
  pairs: boolean;
  bindings: Bindings;
  save: (key: string) => void;
}) {
  const [recording, record] = useState(false);
  const [problem, setProblem] = useState("");
  const held = useRef(new Set<string>());
  const example = pairs ? ", or hold both Shift keys." : ".";
  const shared = taken(bindings, value);
  function finish(key: string, input: HTMLInputElement) {
    setProblem("");
    save(key);
    input.blur();
  }
  return (
    <div className="pref-model">
      <div className="row">
        <TextField
          size="sm"
          readOnly
          className="key-capture"
          data-recording={recording || undefined}
          aria-label={"Shortcut for " + title}
          placeholder={recording ? "Press shortcut" : "Off"}
          value={recording ? "" : (keyPairs[value]?.label ?? shortcutText(value))}
          onFocus={() => {
            held.current.clear();
            setProblem("");
            record(true);
            void call("pauseSnapShots", true).catch(() => {});
          }}
          onBlur={() => {
            record(false);
            void call("pauseSnapShots", false).catch(() => {});
          }}
          onKeyUp={(e) => held.current.delete(e.code)}
          onKeyDown={(e) => {
            if (e.key === "Tab") return;
            e.preventDefault();
            e.stopPropagation();
            if (e.key === "Escape") return e.currentTarget.blur();
            if (e.repeat) return;
            const { key, code, ctrlKey, metaKey, altKey, shiftKey } = e;
            held.current.add(code);
            const pair = pairOf[key];
            if (pair) {
              const name = code.replace(/(Left|Right)$/, "");
              if (pairs && held.current.has(name + "Left") && held.current.has(name + "Right"))
                finish(pair, e.currentTarget);
              return;
            }
            const digit = /^Digit(\d)$/.exec(code)?.[1];
            const next = chord({ key: digit ?? key, ctrlKey, metaKey, altKey, shiftKey });
            if (!next) return;
            if (accelerator(next)) finish(next, e.currentTarget);
            else setProblem("Use two modifiers and a key, such as Alt+Shift+S" + example);
          }}
        />
        {value && (
          <button
            data-tip="Turn off"
            aria-label={"Turn off shortcut for " + title}
            onClick={() => save("")}
          >
            <X />
          </button>
        )}
      </div>
      {problem ? (
        <small role="alert">{problem}</small>
      ) : (
        shared.length > 0 && <small>Takes this shortcut from {shared.join(", ")}.</small>
      )}
    </div>
  );
}
