// Follows W Code's Hotkeys page, which adapts T3 Code's KeybindingsSettings.
import { useState, type KeyboardEvent, type ReactNode } from "react";
import { ChevronDown, Ellipsis, Keyboard, Plus, Search, TriangleAlert, Undo2, X } from "lucide-react";
import { resolvePreferences, sameValue } from "../../../packages/preferences";
import {
  chord,
  commandIds,
  commands,
  conflicts,
  isPlain,
  normalKey,
  rulesOf,
  type Bindings,
  type Command,
  type Rule,
} from "../../../packages/preferences/keymap";
import { ActionMenu, type MenuItem } from "../popover";
import { Select, SuggestInput } from "../ui/Select";
import { shortcutText } from "../ui/shortcut";
import { Group, type ControlProps } from "./Controls";
import { validWhen, WhenEditor } from "./WhenEditor";
import "./hotkeys.css";

/** One shortcut of a command, or a command that has none. */
type Entry = { id: Command; index: number; rule?: Rule; changed: boolean };
const filters = { all: "All commands", changed: "Changed", unassigned: "Unassigned" };
const titles = commandIds.map((id) => commands[id].title);

/** The shortcut a key press records. A digit is named by its key, as Shift types a symbol there. */
function recorded(e: KeyboardEvent) {
  if (e.repeat || e.nativeEvent.isComposing || e.getModifierState("AltGraph")) return "";
  const digit = e.shiftKey && /^Digit(\d)$/.exec(e.code)?.[1];
  return chord(digit ? { ...pick(e), key: digit } : pick(e));
}
const pick = ({ key, ctrlKey, metaKey, altKey, shiftKey }: KeyboardEvent) => ({
  key,
  ctrlKey,
  metaKey,
  altKey,
  shiftKey,
});
const isEscape = (e: KeyboardEvent) => chord(pick(e)) === "Escape";

function Keys({ value }: { value: string }) {
  return value.split(" ").map((part, i) => <kbd key={i}>{shortcutText(part)}</kbd>);
}

/** The recorder, condition and Save button that a saved row and the new row share. */
function KeyRow({
  id,
  title,
  rule,
  heading,
  bindings,
  options = [],
  save,
  another,
  cancel,
}: {
  id?: Command;
  title: string;
  rule?: Rule;
  heading: ReactNode;
  bindings: Bindings;
  options?: MenuItem[];
  save: (rule: Rule) => void;
  another?: () => void;
  cancel?: () => void;
}) {
  const [key, setKey] = useState(rule?.key ?? "");
  const [edited, setWhen] = useState<string>();
  // A first shortcut starts with the condition the command normally has.
  const start = (rule ?? (id && commands[id].rules[0]))?.when ?? "";
  const when = edited ?? start;
  // A new shortcut for a known command has nothing left to choose but its key.
  const [recording, record] = useState<"first" | "second" | null>(id && cancel ? "first" : null);
  const [condition, openCondition] = useState<HTMLElement | null>(null);
  const [menu, openMenu] = useState<HTMLElement | null>(null);
  const dirty = key !== (rule?.key ?? "") || (!!rule && when.trim() !== start);
  const draft: Rule = { key, ...(when.trim() && { when: when.trim() }) };
  const shared =
    id && key && validWhen(when)
      ? conflicts(bindings, id, draft).map((other) => commands[other].title)
      : [];
  const warning = shared.length
    ? "Also used by " + shared.join(", ") + ". The last one you changed runs when both apply."
    : "";
  const input = dirty || recording || cancel;
  return (
    <>
      <div className="key-copy">
        {heading}
        {(rule || dirty || cancel) && (
          <div className="key-when">
            When
            <button
              type="button"
              aria-label={"Edit when clause for " + title}
              aria-expanded={!!condition}
              onClick={(e) => openCondition(condition ? null : e.currentTarget)}
            >
              <span className="clip">{when.trim() || "Always"}</span>
              <ChevronDown />
            </button>
            {condition && (
              <WhenEditor
                anchor={condition}
                value={when}
                change={setWhen}
                close={() => openCondition(null)}
              />
            )}
          </div>
        )}
        {warning && dirty && <p className="key-warning">{warning}</p>}
        {dirty && key && isPlain(key) && <p>Typing in a text field does not run this shortcut.</p>}
      </div>
      <div className="pref-control key-control">
        {warning && !dirty && (
          <span className="key-warning" data-tip={warning} role="img" aria-label={warning} tabIndex={0}>
            <TriangleAlert />
          </span>
        )}
        {options.length > 0 && (
          <button
            type="button"
            className="key-more"
            aria-label={"Actions for " + title}
            aria-haspopup="menu"
            aria-expanded={!!menu}
            onClick={(e) => openMenu(menu ? null : e.currentTarget)}
          >
            <Ellipsis />
          </button>
        )}
        {menu && (
          <ActionMenu anchor={menu} label={title} items={options} onClose={() => openMenu(null)} />
        )}
        {input ? (
          <input
            readOnly
            autoFocus={recording === "first"}
            data-recording={recording ?? undefined}
            className="key-capture"
            aria-label={"Shortcut for " + title}
            placeholder={
              recording === "second" ? "Press second key" : recording ? "Press shortcut" : "Unassigned"
            }
            value={recording ? "" : shortcutText(key)}
            onFocus={() => record((now) => now ?? "first")}
            onBlur={() => record(null)}
            onClick={() => record((now) => now ?? "first")}
            onKeyDown={(e) => {
              if (!recording || chord(pick(e)) === "Tab" || chord(pick(e)) === "Shift+Tab") return;
              e.preventDefault();
              e.stopPropagation();
              if (isEscape(e)) {
                if (recording === "first") setKey(rule?.key ?? "");
                record(null);
                return;
              }
              const value = recorded(e);
              if (!value) return;
              setKey(recording === "second" ? key + " " + value : value);
              record(null);
            }}
          />
        ) : (
          <button
            type="button"
            className="key-pill"
            aria-label={"Edit shortcut for " + title + ": " + (rule ? shortcutText(key) : "Unassigned")}
            onClick={() => record("first")}
          >
            {rule ? <Keys value={key} /> : "Unassigned"}
          </button>
        )}
        {!input && another && (
          <button
            type="button"
            data-tip="Add another shortcut"
            aria-label={"Add another shortcut for " + title}
            onClick={another}
          >
            <Plus />
          </button>
        )}
        {input && key && !recording && !key.includes(" ") && (
          <button
            type="button"
            data-tip="Press this shortcut, then a second key"
            onClick={(e) => {
              record("second");
              e.currentTarget.parentElement?.querySelector("input")?.focus();
            }}
          >
            Add second key
          </button>
        )}
        {input && (dirty || cancel) && (
          <button
            type="button"
            className="wc-primary"
            disabled={!id || !key || !!recording || !validWhen(when)}
            onClick={() => save(draft)}
          >
            Save
          </button>
        )}
        {(cancel || (dirty && !recording)) && (
          <button
            type="button"
            data-tip
            aria-label="Cancel"
            onClick={() => {
              setKey(rule?.key ?? "");
              setWhen(undefined);
              cancel?.();
            }}
          >
            <X />
          </button>
        )}
      </div>
    </>
  );
}

function NewKey({
  bindings,
  save,
  cancel,
}: {
  bindings: Bindings;
  save: (id: Command, rule: Rule) => void;
  cancel: () => void;
}) {
  const [name, setName] = useState("");
  const id = commandIds.find((id) => commands[id].title === name);
  return (
    <div className="pref-group">
      <div className="pref-row key-row">
        <KeyRow
          id={id}
          title="new shortcut"
          bindings={bindings}
          heading={
            <SuggestInput
              label="Command"
              placeholder="Choose a command"
              autoFocus
              value={name}
              suggestions={titles}
              onValue={setName}
            />
          }
          save={(rule) => id && save(id, rule)}
          cancel={cancel}
        />
      </div>
    </div>
  );
}

export function Hotkeys({ controller, scope }: ControlProps) {
  const { stored, write } = controller;
  const [query, search] = useState("");
  const [finding, find] = useState(false);
  const [exact, setExact] = useState("");
  const [filter, setFilter] = useState<keyof typeof filters>("all");
  const [adding, add] = useState(false);
  const [extending, extend] = useState<Command>();
  const { bindings } = resolvePreferences(stored, scope);
  const saved = stored[scope].bindings ?? {};
  const inherited = scope === "project" ? resolvePreferences(stored, "device").bindings : {};

  // The last changed command wins a shared shortcut, so a change moves it to the end.
  function save(id: Command, rules: Rule[]) {
    const { [id]: _, ...rest } = saved;
    write(scope, {
      bindings: sameValue(rules, rulesOf(inherited, id)) ? rest : { ...rest, [id]: rules },
    });
  }
  function reset(id: Command) {
    const { [id]: _, ...rest } = saved;
    write(scope, { bindings: rest });
  }

  const entries = commandIds.flatMap((id): Entry[] => {
    const rules = rulesOf(bindings, id);
    const changed = Object.hasOwn(saved, id);
    return rules.length
      ? rules.map((rule, index) => ({ id, index, rule, changed }))
      : [{ id, index: 0, changed }];
  });
  const words = query.toLowerCase().replaceAll("strg", "ctrl").split(/\s+/).filter(Boolean);
  const shown = entries.filter(({ id, rule, changed }) => {
    if (filter === "changed" ? !changed : filter === "unassigned" && rule) return false;
    if (exact) return !!rule && normalKey(rule.key)?.split(" ")[0] === normalKey(exact);
    const { title, group } = commands[id];
    const text = [title, group, rule && shortcutText(rule.key) + " " + rule.key, rule?.when]
      .join(" ")
      .toLowerCase();
    return words.every((word) => text.includes(word));
  });
  const groups = Map.groupBy(shown, ({ id }) => commands[id].group);

  function row({ id, index, rule, changed }: Entry) {
    const { title } = commands[id];
    const rules = rulesOf(bindings, id);
    const options: MenuItem[] = [];
    if (rule) options.push(["Remove shortcut", () => save(id, rules.toSpliced(index, 1))]);
    if (changed)
      options.push([
        scope === "project" ? "Reset to all projects" : "Reset to default",
        () => reset(id),
      ]);
    return (
      <div
        key={id + index + JSON.stringify(rule)}
        id={"pref-key-" + id + (index || "")}
        tabIndex={-1}
        className="pref-row key-row"
      >
        <KeyRow
          {...{ id, title, rule, bindings, options }}
          heading={
            <h3>
              {title}
              {changed && !rulesOf(inherited, id).some((other) => sameValue(other, rule)) && (
                <small>Changed</small>
              )}
            </h3>
          }
          save={(next) => save(id, rule ? rules.with(index, next) : [next])}
          another={rule && (() => extend(id))}
        />
      </div>
    );
  }
  function extraRow(id: Command) {
    const { title } = commands[id];
    return (
      <div key={"another " + id} className="pref-row key-row">
        <KeyRow
          id={id}
          title={"another " + title}
          bindings={bindings}
          heading={<h3>{title}</h3>}
          save={(rule) => {
            save(id, [...rulesOf(bindings, id), rule]);
            extend(undefined);
          }}
          cancel={() => extend(undefined)}
        />
      </div>
    );
  }
  return (
    <>
      <div className="key-toolbar">
        <div className="pref-search pref-filter">
          <Search />
          <input
            placeholder={finding ? "Press shortcut" : "Search commands or shortcuts"}
            aria-label="Search hotkeys"
            readOnly={finding}
            data-recording={finding || undefined}
            value={exact ? shortcutText(exact) : query}
            onChange={(e) => {
              setExact("");
              search(e.target.value);
            }}
            onBlur={() => find(false)}
            onKeyDown={(e) => {
              if (!finding) {
                if (!isEscape(e) || !(query || exact)) return;
                e.preventDefault();
                e.stopPropagation();
                search("");
                setExact("");
                return;
              }
              if (e.key === "Tab" && !e.ctrlKey && !e.altKey) return;
              e.preventDefault();
              e.stopPropagation();
              const value = isEscape(e) ? "Escape" : recorded(e);
              if (!value) return;
              if (value !== "Escape") setExact(value);
              find(false);
            }}
          />
          <button
            type="button"
            data-tip
            aria-label="Search by pressing a shortcut"
            aria-pressed={finding}
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              search("");
              setExact("");
              find(!finding);
              e.currentTarget.parentElement?.querySelector("input")?.focus();
            }}
          >
            <Keyboard />
          </button>
        </div>
        <span className="pref-choice">
          <Select
            label="Filter shortcuts"
            value={filter}
            options={Object.entries(filters) as [keyof typeof filters, string][]}
            onChange={setFilter}
          />
        </span>
        <button type="button" className="pref-action" disabled={adding} onClick={() => add(true)}>
          <Plus /> Add shortcut
        </button>
        {Object.keys(saved).length > 0 && (
          <button type="button" className="pref-action" onClick={() => write(scope, { bindings: null })}>
            <Undo2 /> Reset all
          </button>
        )}
      </div>
      {adding && (
        <NewKey
          bindings={bindings}
          save={(id, rule) => {
            save(id, [...rulesOf(bindings, id), rule]);
            add(false);
          }}
          cancel={() => add(false)}
        />
      )}
      {[...groups].map(([title, list]) => (
        <Group key={title} title={title}>
          {list.flatMap((entry, i) =>
            entry.id === extending && list[i + 1]?.id !== extending
              ? [row(entry), extraRow(extending)]
              : [row(entry)],
          )}
        </Group>
      ))}
      {!shown.length && <p>No hotkeys match your search.</p>}
    </>
  );
}
