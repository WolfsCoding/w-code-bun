import { useState } from "react";
import { Pencil, Search, X } from "lucide-react";
import { binding, commands, resolvePreferences, type Command } from "../../../packages/preferences";
import { Group, Row, type ControlProps } from "./Controls";
import { chord } from "./preferences";

const ids = Object.keys(commands) as Command[];
export function Keybindings({ controller, scope }: ControlProps) {
  const [query, filter] = useState("");
  const [recording, record] = useState<Command | null>(null);
  const [warning, warn] = useState("");
  const { stored, write } = controller;
  const prefs = resolvePreferences(stored, scope);
  function save(id: Command, value?: string) {
    const inherited =
      scope === "project" ? binding(resolvePreferences(stored, "device"), id) : commands[id][1];
    const next = value ?? inherited;
    const conflict = ids.find((other) => other !== id && next && binding(prefs, other) === next);
    if (conflict) {
      warn(next + " is already assigned to " + commands[conflict][0] + ".");
      return;
    }
    const bindings = { ...stored[scope].bindings };
    if (value === undefined) delete bindings[id];
    else bindings[id] = value;
    write(scope, { bindings });
    record(null);
    warn("");
  }
  const matches = ids.filter((id) =>
    (commands[id][0] + " " + binding(prefs, id)).toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <>
      <div className="pref-search pref-filter">
        <Search />
        <input
          placeholder="Search keybindings"
          aria-label="Search keybindings"
          value={query}
          onChange={(e) => filter(e.target.value)}
        />
      </div>
      {warning && <p role="alert">{warning}</p>}
      {matches.length ? (
        <Group
          title="Workbench"
          action={
            Object.keys(stored[scope].bindings ?? {}).length > 0 && (
              <button
                onClick={() => {
                  write(scope, { bindings: null });
                  warn("");
                }}
              >
                Reset keybindings
              </button>
            )
          }
        >
          {matches.map((id) => {
            const title = commands[id][0];
            const shortcut = binding(prefs, id);
            return (
              <Row
                key={id}
                id={id}
                title={title}
                reset={Object.hasOwn(stored[scope].bindings ?? {}, id) ? () => save(id) : undefined}
              >
                {recording === id ? (
                  <input
                    autoFocus
                    readOnly
                    data-recording=""
                    aria-label={"Keybinding for " + title}
                    placeholder="Press shortcut"
                    onBlur={() => {
                      record(null);
                      warn("");
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Tab") return;
                      e.preventDefault();
                      e.stopPropagation();
                      if (e.key === "Escape") {
                        record(null);
                        warn("");
                        return;
                      }
                      const value = chord(e);
                      if (!value || e.repeat || e.nativeEvent.isComposing) return;
                      // The integrated workbench only dispatches Ctrl or Command combinations.
                      if (!e.ctrlKey && !e.metaKey) {
                        warn("Include Ctrl or Command in the shortcut.");
                        return;
                      }
                      save(id, value);
                    }}
                  />
                ) : (
                  <button
                    aria-label={"Edit shortcut for " + title}
                    onClick={() => {
                      record(id);
                      warn("");
                    }}
                  >
                    {shortcut ? <kbd>{shortcut.split("+").join(" + ")}</kbd> : "Unassigned"}
                    <Pencil />
                  </button>
                )}
                {shortcut && recording !== id && (
                  <button aria-label={"Remove shortcut for " + title} onClick={() => save(id, "")}>
                    <X />
                  </button>
                )}
              </Row>
            );
          })}
        </Group>
      ) : (
        <p>No keybindings match your search.</p>
      )}
    </>
  );
}
