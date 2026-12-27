// Adapted from T3 Code's KeybindingsSettings.tsx. See licenses/t3code.txt.
import {
  useDeferredValue,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { flushSync } from "react-dom";
import { ChevronDown, Ellipsis, FileJson, Keyboard, Plus, TriangleAlert, Undo2, X } from "@w-code/icons";
import { isLocked } from "@w-code/policy";
import { resolvePreferences } from "@w-code/preferences";
import {
  chord,
  commandIds,
  conflicts,
  isPlain,
  normalKey,
  parseBindings,
  validBindings,
  type Bindings,
  type Command,
  type Rule,
} from "@w-code/preferences/keymap";
import { call } from "../app/api";
import type { ProjectActions } from "../app/workspace";
import { actionProblem } from "../projects/model";
import { t } from "../i18n";
import { ActionMenu, Popover, type MenuItem } from "../ui/popover";
import { KeyField, Keys } from "../ui/Keys";
import { shortcutText } from "../ui/shortcut";
import { SearchField, TextArea } from "../ui/TextField";
import { Group, type ControlProps } from "./Controls";
import { WhenEditor } from "./WhenEditor";
import {
  bindingRows,
  editBinding,
  filterBindings,
  groupOf,
  matchesCommand,
  previewRules,
  scriptRows,
  titleOf,
  type BindingRow,
  type ScriptRow,
} from "./keybindings.logic";
import "./hotkeys.css";

const escape = (e: KeyboardEvent) => chord(e) === "Escape";
function recorded(e: KeyboardEvent) {
  const { key, code, ctrlKey, metaKey, altKey, shiftKey } = e;
  const mac = navigator.platform.startsWith("Mac");
  if (
    e.repeat ||
    e.nativeEvent.isComposing ||
    e.keyCode === 229 ||
    (!mac && e.getModifierState("AltGraph"))
  )
    return "";
  const digit = (shiftKey || altKey) && /^Digit(\d)$/.exec(code)?.[1];
  const option =
    mac && altKey && (key === "Dead" || !/^[a-z]$/i.test(key)) && /^Key([A-Z])$/.exec(code)?.[1];
  return chord({ key: digit || option || key, ctrlKey, metaKey, altKey, shiftKey });
}

function CommandPicker({
  bindings,
  value,
  select,
}: {
  bindings: Bindings;
  value?: Command;
  select: (id: Command) => void;
}) {
  const [anchor, open] = useState<HTMLElement | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [query, search] = useState("");
  const [index, highlight] = useState(0);
  const list = useId();
  const options = commandIds
    .filter((id) => matchesCommand(id, query))
    .sort((a, b) => titleOf(a).localeCompare(titleOf(b), undefined, { numeric: true }));
  function show() {
    search("");
    highlight(0);
    open(trigger.current);
  }
  useLayoutEffect(show, []);
  useLayoutEffect(() => {
    if (anchor) document.getElementById(list + index)?.scrollIntoView({ block: "nearest" });
  }, [list, index, anchor, query]);
  function pick(id: Command) {
    select(id);
    open(null);
  }
  return (
    <>
      <button
        type="button"
        className="wc-select key-command"
        ref={trigger}
        aria-haspopup="dialog"
        aria-expanded={!!anchor}
        aria-label={t("Command")}
        onClick={() => (anchor ? open(null) : show())}
      >
        <span className="clip fill">{value ? titleOf(value) : t("Command")}</span>
        <ChevronDown />
      </button>
      {anchor && (
        <Popover
          anchor={anchor}
          label={t("Command")}
          align="start"
          className="key-picker"
          onClose={() => open(null)}
        >
          <SearchField
            role="combobox"
            aria-label={t("Search")}
            placeholder={t("Search")}
            value={query}
            aria-controls={list}
            aria-expanded
            aria-autocomplete="list"
            aria-activedescendant={options[index] && list + index}
            onChange={(e) => {
              search(e.target.value);
              highlight(0);
            }}
            onKeyDown={(e) => {
              if (!options.length || e.nativeEvent.isComposing) return;
              const step = (
                { ArrowUp: -1, ArrowDown: 1, PageUp: -8, PageDown: 8 } as Record<string, number>
              )[e.key];
              if (step) highlight(Math.min(options.length - 1, Math.max(0, index + step)));
              else if (e.key === "Enter") pick(options[index]);
              else return;
              e.preventDefault();
            }}
          />
          <div role="listbox" aria-label={t("Command")} id={list} className="scroll">
            {options.map((id, i) => (
              <div
                key={id}
                role="option"
                aria-selected={value === id}
                aria-label={titleOf(id)}
                id={list + i}
                data-active={index === i || undefined}
                onPointerMove={() => highlight(i)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(id)}
              >
                <span>{titleOf(id)}</span>
                <span>
                  {previewRules(bindings, id).map(({ key, when }, j) => (
                    <kbd key={j} data-tip={when}>
                      {shortcutText(key)}
                    </kbd>
                  ))}
                </span>
              </div>
            ))}
            {!options.length && <p className="pref-empty">{t("No results found.")}</p>}
          </div>
        </Popover>
      )}
    </>
  );
}

type EditProps = {
  bindings: Bindings;
  saving: boolean;
  save: (bindings: Bindings, close?: () => void) => void;
  saveScript: (row: ScriptRow, rule?: Rule) => void;
};

function KeyRow({
  row,
  bindings,
  saving,
  save,
  saveScript,
  cancel,
  add,
  initial,
  anchor,
}: EditProps & {
  row?: BindingRow | ScriptRow;
  cancel?: () => void;
  add?: (id: Command) => void;
  initial?: Command;
  anchor?: string;
}) {
  const [selected, select] = useState(initial);
  const id = row?.id ?? selected;
  const script = row && !row.id ? row : undefined;
  const title = id ? titleOf(id) : (script?.title ?? t("new keybinding"));
  const rule = row?.rule;
  const start = row?.unassigned ? "" : (rule?.key ?? "");
  const [key, setKey] = useState(start);
  const [edited, setWhen] = useState<string>();
  const [valid, setValid] = useState(true);
  const startWhen = row?.unassigned ? (row.original?.when ?? "") : (rule?.when ?? "");
  const when = edited ?? startWhen;
  const [recording, record] = useState<"first" | "second" | null>(initial ? "first" : null);
  const [condition, openCondition] = useState<HTMLElement | null>(null);
  const [menu, openMenu] = useState<HTMLElement | null>(null);
  const pill = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const dirty = key !== start || when !== startWhen;
  const draft: Rule = { key, ...(when && { when }) };
  const shared = useMemo(
    () => (key ? conflicts(bindings, id, { key, when }).map(titleOf) : []),
    [bindings, id, key, when],
  );
  const warning = shared.length
    ? t("Conflicts with {commands}.", {
        commands: shared.slice(0, 3).join(", ") + (shared.length > 3 ? t(", and more") : ""),
      })
    : "";
  const showPill = row && !dirty && !recording;
  const next =
    id && key && (dirty || !row)
      ? editBinding(bindings, id, row?.id ? row.index : undefined, draft)
      : undefined;
  const options: MenuItem[] = [];
  const problem =
    script && key && actionProblem({ ...script.action, shortcut: key }, script.actions, shared[0]);
  if (script && rule) {
    options.push({ label: t("Remove"), destructive: true, action: () => saveScript(script) });
  }
  if (row?.id) {
    const update = (next?: Rule) => save(editBinding(bindings, row.id, row.index, next));
    if (row.source === "Custom" && row.original)
      options.push([t("Reset to default"), () => update(row.original)]);
    if (row.source === "Default" && rule)
      options.push({
        label: t("Unassign"),
        destructive: true,
        action: () => update({ key: rule.key, when: "false" }),
      });
    else if (rule && (!row.unassigned || !row.original))
      options.push({ label: t("Remove"), destructive: true, action: () => update() });
    if (add && rule) options.push([t("Add another shortcut"), () => add(row.id)]);
  }
  function capture(e: KeyboardEvent<HTMLInputElement>) {
    if (!recording && e.key === "Tab") return;
    e.preventDefault();
    e.stopPropagation();
    if (escape(e)) {
      const field = e.currentTarget;
      flushSync(() => {
        if (recording !== "second") setKey(start);
        record(null);
      });
      if (pill.current) pill.current.focus();
      else field.blur();
      return;
    }
    const value = recorded(e);
    if (!value) return;
    setKey(recording === "second" ? key + " " + value : value);
    record(null);
  }
  const saveButton = (
    <button
      type="button"
      className="wc-primary"
      disabled={
        saving ||
        !valid ||
        (script ? !key || !!problem || key.length > 40 : !next || !validBindings(next))
      }
      onClick={() => (script ? saveScript(script, draft) : next && save(next, cancel))}
    >
      {saving ? t("Saving") : t("Save")}
    </button>
  );
  return (
    <div id={anchor} tabIndex={-1} className={"pref-row key-row" + (row ? "" : " key-new")}>
      <div className="key-copy">
        <h3>
          {row ? (
            <span data-tip={row.id ?? "script." + row.action.id}>
              {title}
              {row.source !== "Default" && <small>{t(row.source)}</small>}
            </span>
          ) : initial ? (
            titleOf(initial)
          ) : (
            t("New keybinding")
          )}
        </h3>
        {row?.unassigned && !dirty ? (
          <p>{t("No keyboard shortcut assigned. Click Unassigned to set one.")}</p>
        ) : (
          <div className="key-when">
            {t("When")}
            <button
              type="button"
              aria-label={t("Edit when clause for {title}", { title })}
              aria-expanded={!!condition}
              onClick={(e) => {
                setValid(true);
                openCondition(condition ? null : e.currentTarget);
              }}
            >
              <span className="clip">{when || t("Always")}</span>
              <ChevronDown />
            </button>
            {condition && (
              <WhenEditor
                anchor={condition}
                value={when}
                change={setWhen}
                validity={setValid}
                close={() => {
                  openCondition(null);
                  setValid(true);
                }}
              />
            )}
          </div>
        )}
        {key && (dirty || !row) && isPlain(key) && (
          <p>{t("Typing in a text field does not run this shortcut.")}</p>
        )}
        {next && !validBindings(next) && (
          <p role="alert">{t("Check the shortcut and use at most 20 keybindings per command.")}</p>
        )}
        {dirty && problem && <p role="alert">{problem}</p>}
      </div>
      <div className="pref-control key-control">
        {!row && !initial && <CommandPicker bindings={bindings} value={selected} select={select} />}
        {warning && (
          <span
            className="key-warning"
            role="img"
            aria-label={warning}
            tabIndex={0}
            data-tip={
              warning + " " + t("The most recent matching binding wins when both conditions can apply.")
            }
          >
            <TriangleAlert />
          </span>
        )}
        {options.length > 0 && (
          <button
            type="button"
            className="key-more"
            disabled={saving}
            aria-label={t("Actions for {title}", { title })}
            aria-haspopup="menu"
            aria-expanded={!!menu}
            onClick={(e) => openMenu(menu ? null : e.currentTarget)}
          >
            <Ellipsis />
          </button>
        )}
        {menu && (
          <ActionMenu
            anchor={menu}
            align="end"
            label={title}
            items={options}
            onClose={() => openMenu(null)}
          />
        )}
        {row && dirty && saveButton}
        {showPill ? (
          <button
            type="button"
            ref={pill}
            className="key-pill"
            aria-label={t("Edit shortcut for {title}: {key}", {
              title,
              key: key ? shortcutText(key) : t("Unassigned"),
            })}
            onClick={() => record("first")}
          >
            {key ? <Keys keys={key} /> : t("Unassigned")}
          </button>
        ) : (
          <KeyField
            ref={input}
            size="sm"
            autoFocus={!!recording}
            data-recording=""
            data-keybinding-capture=""
            className="key-capture"
            aria-label={t("Keybinding for {title}", { title })}
            placeholder={
              recording === "second"
                ? t("Press second key")
                : recording
                  ? t("Press shortcut")
                  : t("Unassigned")
            }
            keys={recording ? "" : key}
            onFocus={() => record((now) => now ?? "first")}
            onBlur={() => record(null)}
            onClick={() => record((now) => now ?? "first")}
            onKeyDown={capture}
          />
        )}
        {!script && !showPill && key && !recording && !key.includes(" ") && (
          <button
            type="button"
            data-tip
            aria-label={t("Add second key")}
            onClick={() => {
              record("second");
              input.current?.focus();
            }}
          >
            <Plus />
          </button>
        )}
        {!row && saveButton}
        {cancel && (
          <button
            type="button"
            data-tip={t("Cancel")}
            aria-label={t("Cancel new keybinding")}
            onClick={cancel}
          >
            <X />
          </button>
        )}
      </div>
    </div>
  );
}

function BindingFile({ bindings, saving, save, close }: EditProps & { close: () => void }) {
  const [text, edit] = useState(() => JSON.stringify(bindings, null, 2));
  const [error, fail] = useState("");
  function submit() {
    try {
      save(parseBindings(text), close);
    } catch (error) {
      fail(String(error));
    }
  }
  return (
    <Group
      title="keybindings.json"
      action={
        <button aria-label={t("Close keybindings.json")} onClick={close}>
          <X />
        </button>
      }
    >
      <div
        className="key-file"
        onKeyDown={(e) => {
          if (escape(e)) {
            e.preventDefault();
            e.stopPropagation();
            close();
          } else if ((e.ctrlKey || e.metaKey) && e.key === "s") {
            e.preventDefault();
            if (!saving) submit();
          }
        }}
      >
        <TextArea
          autoFocus
          code
          aria-label="keybindings.json"
          value={text}
          spellCheck={false}
          rows={12}
          onChange={(e) => {
            edit(e.target.value);
            fail("");
          }}
        />
        {error && <p role="alert">{error}</p>}
        <button className="wc-primary" disabled={saving} onClick={submit}>
          {saving ? t("Saving") : t("Save")}
        </button>
      </div>
    </Group>
  );
}

export function Keybindings({
  controller,
  scope,
  desktop,
  projects,
}: ControlProps & { desktop: boolean; projects: ProjectActions }) {
  const { stored, keybindingsProblem } = controller;
  const [query, search] = useState("");
  const [finding, find] = useState(false);
  const [exact, setExact] = useState("");
  const [adding, add] = useState<{ id?: Command }>();
  const [file, showFile] = useState(false);
  const [error, fail] = useState("");
  const [saving, busy] = useState(false);
  const { bindings, defaultActions } = useMemo(() => resolvePreferences(stored, scope), [stored, scope]);
  const project = scope === "project";
  const locked = isLocked(stored.policy, "bindings");
  const readOnly = project || locked || !!keybindingsProblem;
  const all = useMemo(
    () => [
      ...bindingRows(bindings, project ? stored.project.bindings : undefined),
      ...(!project || projects.list.some((item) => controller.members.includes(item.id) && !item.actions)
        ? scriptRows(defaultActions)
        : []),
      ...projects.list.flatMap((item) =>
        item.actions && (!project || controller.members.includes(item.id))
          ? scriptRows(item.actions, item)
          : [],
      ),
    ],
    [bindings, stored, project, defaultActions, projects.list, controller.members],
  );
  const filter = useDeferredValue(query);
  const shown = exact
    ? all.filter(
        ({ rule, unassigned }) =>
          !unassigned && rule && normalKey(rule.key)?.split(" ")[0] === normalKey(exact),
      )
    : filterBindings(all, filter);
  const groups = Map.groupBy(shown, groupOf);
  const order = [
    "Navigation",
    "Threads",
    "Composer",
    "Terminal",
    "Preview & diff",
    "Appearance",
    "Project scripts",
    "Clipboard & undo",
    "Editor",
  ];
  const notice = t("The browser may claim some shortcuts first. The desktop app receives them all.");
  const toolbar = useRef<HTMLDivElement>(null);
  const save: EditProps["save"] = async (value, close) => {
    if (readOnly || saving) return;
    busy(true);
    if (await controller.saveBindings(value)) close?.();
    busy(false);
  };
  const saveScript = async (row: ScriptRow, rule?: Rule) => {
    if (readOnly || saving) return;
    const actions = row.actions.map((action) =>
      action === row.action
        ? {
            ...action,
            shortcut: rule?.key,
            shortcutWhen: rule?.when,
          }
        : action,
    );
    if (!row.project) return controller.write("device", { defaultActions: actions });
    busy(true);
    try {
      await projects.update(row.project.id, { actions });
    } finally {
      busy(false);
    }
  };
  const editor = { bindings, saving, save, saveScript };
  async function openFile() {
    fail("");
    try {
      if (!desktop || !(await call("openKeybindings"))) showFile(true);
    } catch (error) {
      fail(t("Unable to open keybindings file") + ". " + String(error));
    }
  }
  return (
    <>
      <Group
        title={t("Keybindings")}
        action={
          !desktop && (
            <button className="key-warning" aria-label={notice} data-tip>
              <TriangleAlert />
            </button>
          )
        }
      >
        <div className="key-toolbar" ref={toolbar} id="pref-keybindings" tabIndex={-1}>
          <SearchField
            size="sm"
            role="searchbox"
            enterKeyHint="search"
            aria-label={t("Search keybindings")}
            placeholder={finding ? t("Press shortcut") : t("Search keybindings")}
            readOnly={finding}
            data-recording={finding || undefined}
            value={exact ? shortcutText(exact) : query}
            onChange={(e) => {
              setExact("");
              search(e.target.value);
            }}
            onBlur={() => find(false)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (escape(e)) {
                e.preventDefault();
                if (finding || query || exact || e.repeat) {
                  e.stopPropagation();
                  search("");
                  setExact("");
                  find(false);
                } else e.currentTarget.blur();
                return;
              }
              if (!finding) return;
              e.preventDefault();
              e.stopPropagation();
              const value = recorded(e);
              if (value) {
                setExact(value);
                find(false);
              }
            }}
          >
            <button
              type="button"
              data-tip
              aria-label={t("Search by pressing a shortcut")}
              aria-pressed={finding}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                search("");
                setExact("");
                find(!finding);
                toolbar.current?.querySelector("input")?.focus();
              }}
            >
              <Keyboard />
            </button>
          </SearchField>
          <button
            type="button"
            className="pref-action"
            disabled={readOnly || !!adding}
            onClick={() => add({})}
          >
            <Plus /> {t("Add keybinding")}
          </button>
          <button
            type="button"
            data-tip
            className="pref-action"
            disabled={project || locked || file}
            aria-label={t("Open keybindings.json")}
            onClick={openFile}
          >
            <FileJson />
          </button>
          {!!Object.keys(bindings).length && !readOnly && (
            <button
              className="pref-action"
              data-tip
              disabled={saving}
              aria-label={t("Reset all")}
              onClick={() => save({})}
            >
              <Undo2 />
            </button>
          )}
        </div>
      </Group>
      {(error || keybindingsProblem) && (
        <p role="alert">{error || "keybindings.json — " + keybindingsProblem}</p>
      )}
      {project ? (
        <p>{t("Environment-wide setting. Select All projects to change it.")}</p>
      ) : (
        locked && <p>{t("Managed by {organization}", { organization: stored.policy!.organization })}</p>
      )}
      <div className="key-groups" inert={readOnly}>
        {file && <BindingFile {...editor} close={() => showFile(false)} />}
        {adding && (
          <div className="pref-group">
            <KeyRow {...editor} initial={adding.id} cancel={() => add(undefined)} />
          </div>
        )}
        {[...groups]
          .sort(([a], [b]) => order.indexOf(a) - order.indexOf(b))
          .map(([title, list]) => (
            <Group key={title} title={t(title)}>
              {list.map((row, i) => (
                <KeyRow
                  key={JSON.stringify([
                    row.id ? [row.id, row.index] : [row.project?.id, row.action.id],
                    row.rule,
                  ])}
                  {...editor}
                  row={row}
                  anchor={row.id && list[i - 1]?.id !== row.id ? "pref-key-" + row.id : undefined}
                  add={
                    adding
                      ? undefined
                      : (id) => {
                          add({ id });
                          toolbar.current?.scrollIntoView({ block: "start" });
                        }
                  }
                />
              ))}
            </Group>
          ))}
        {!shown.length && (
          <div className="pref-group pref-empty">{t("No keybindings match your search.")}</div>
        )}
      </div>
    </>
  );
}
