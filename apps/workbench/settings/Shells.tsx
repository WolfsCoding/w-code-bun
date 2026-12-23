import { useState } from "react";
import { Plus, X } from "lucide-react";
import type { PreferencePatch, Preferences } from "../../../packages/preferences";
import {
  maxCustomShells,
  splitArgs,
  validShellName,
  validShellPath,
  type CustomShell,
} from "../../../packages/preferences/shells";
import { shellNames } from "../terminal/profiles";
import { Choice, TextInput } from "./Controls";

type Props = {
  /** The shells the host found, its default first. */
  found: string[];
  prefs: Preferences;
  update: (patch: PreferencePatch) => void;
};

export function DefaultShell({ found, prefs, update }: Props) {
  const names = shellNames(found, prefs);
  return (
    <Choice
      title="Default shell"
      options={{
        "": found.length ? `Automatic (${found[0]})` : "Automatic",
        ...Object.fromEntries(names.map((name) => [name, name])),
      }}
      value={names.includes(prefs.terminalShell) ? prefs.terminalShell : ""}
      select={(terminalShell) => update({ terminalShell })}
    />
  );
}

export function ShellEditor({ found, prefs, update }: Props) {
  const shells = prefs.terminalShells;
  // A new shell is saved once it has a name and a path.
  const [draft, setDraft] = useState<CustomShell | null>(null);
  const rows = draft ? [...shells, draft] : shells;
  function change(index: number, next: CustomShell) {
    if (index === shells.length && !(next.name && next.path)) return setDraft(next);
    if (index === shells.length) setDraft(null);
    const { name } = rows[index];
    update({
      terminalShells: rows.map((shell, at) => (at === index ? next : shell)),
      ...(name && prefs.terminalShell === name && { terminalShell: next.name }),
    });
  }
  function remove(index: number) {
    if (index === shells.length) return setDraft(null);
    update({
      terminalShells: shells.filter((_, at) => at !== index),
      ...(prefs.terminalShell === shells[index].name && { terminalShell: "" }),
    });
  }
  return (
    <div className="pref-snooze pref-shells">
      {rows.map((shell, i) => {
        const label = shell.name || "New shell";
        const taken = [...found, ...shells.filter((other) => other !== shell).map(({ name }) => name)];
        return (
          <div role="group" aria-label={label} className="pref-control" key={i}>
            <TextInput
              label="Shell name"
              placeholder="Name"
              value={shell.name}
              check={(name) =>
                !validShellName(name)
                  ? "Enter a name of up to 40 characters."
                  : taken.includes(name)
                    ? "This name is taken."
                    : undefined
              }
              save={(name) => change(i, { ...shell, name })}
            />
            <TextInput
              label="Shell path"
              placeholder="Full path of the program"
              value={shell.path}
              check={(path) =>
                validShellPath(path) ? undefined : "Enter the full path of the program, without quotes."
              }
              save={(path) => change(i, { ...shell, path })}
            />
            <TextInput
              label="Shell arguments"
              placeholder="Arguments"
              value={shell.args}
              check={(args) => (splitArgs(args) ? undefined : "Close the open quote.")}
              save={(args) => change(i, { ...shell, args })}
            />
            <button aria-label={"Remove " + label} data-tip="Remove" onClick={() => remove(i)}>
              <X />
            </button>
          </div>
        );
      })}
      {!draft && shells.length < maxCustomShells && (
        <button className="pref-action" onClick={() => setDraft({ name: "", path: "", args: "" })}>
          <Plus />
          Add shell
        </button>
      )}
    </div>
  );
}
