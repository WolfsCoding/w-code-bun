import { useState, type ComponentProps, type ReactNode } from "react";
import { ChevronDown, ChevronRight, Undo2 } from "lucide-react";
import {
  type PreferencePatch,
  type Preferences,
  type Scope,
  accountPattern,
  defaults,
  fontPattern,
  modelPattern,
  ranges,
  resolvePreferences,
  sameValue,
  textModels,
} from "../../../packages/preferences";
import { cliProviders, providerNames } from "../../../packages/agents/providers";
import { Select, SuggestInput } from "../ui/Select";
import type { Field, TextKey } from "./catalog";
import type { SettingsController } from "./preferences";
import { enableAlerts } from "./notifications";
import { SnapShotKey } from "./SnapShotKey";
import { DefaultShell, ShellEditor } from "./Shells";
import { SnoozeEditor } from "./Snooze";

export function Group({
  title,
  hideTitle,
  action,
  children,
}: {
  title: string;
  hideTitle?: boolean;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section>
      <div className={hideTitle ? "pref-hidden" : "pref-heading"}>
        <h2>{title}</h2>
        {action}
      </div>
      <div className="pref-group">{children}</div>
    </section>
  );
}
export function Row({
  id,
  title,
  description,
  reset,
  below,
  children,
}: {
  id: string;
  title: string;
  description?: ReactNode;
  reset?: () => void;
  /** Wider content under the row, such as a list editor. */
  below?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div id={"pref-" + id} tabIndex={-1} className={below ? "pref-row pref-tall" : "pref-row"}>
      <div>
        <h3>
          {title}
          {reset && (
            <button data-tip="Reset to default" aria-label={"Reset " + title} onClick={reset}>
              <Undo2 />
            </button>
          )}
        </h3>
        {description && <p>{description}</p>}
      </div>
      {children && <div className="pref-control">{children}</div>}
      {below}
    </div>
  );
}
/** The closed fold at the bottom of a card. A search result inside it starts it open. */
export function Advanced({ open: start, children }: { open: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(start);
  return (
    <>
      <button className="pref-advanced" aria-expanded={open} onClick={() => setOpen(!open)}>
        <ChevronRight />
        Advanced
      </button>
      {open && children}
    </>
  );
}
export function Choice({
  title,
  value,
  options,
  select,
}: {
  title: string;
  value: string;
  options: Record<string, string>;
  select: (value: string) => void;
}) {
  return (
    <div className="pref-choice">
      <Select label={title} value={value} options={Object.entries(options)} onChange={select} />
    </div>
  );
}
export function Switch({
  title,
  value,
  update,
}: {
  title: string;
  value: boolean;
  update: (value: boolean) => void;
}) {
  return (
    <button role="switch" aria-label={title} aria-checked={value} onClick={() => update(!value)}>
      <span />
    </button>
  );
}
/** A text box that saves on Enter or blur and puts the saved value back on Escape. */
function textProblem(id: TextKey, text: string) {
  if (!text) return;
  if (id === "onePasswordAccount")
    return accountPattern.test(text) ? undefined : "Enter an account that op account list shows.";
  if (id === "branchPrefix")
    return /^-|[\s~^:?*[\\]|\.\.|\/\//.test(text)
      ? "Use characters that Git allows in a branch name."
      : undefined;
  if (!/^(~($|[\\/])|[a-z]:[\\/]|[\\/])/i.test(text))
    return "Enter a full path, or one that starts with ~/.";
}

export function TextInput({
  label,
  value,
  placeholder,
  check,
  save,
  options,
  width,
}: {
  label: string;
  value: string;
  placeholder?: string;
  /** Returns why the text cannot be saved. */
  check?: (text: string) => string | undefined;
  save: (text: string) => void;
  options?: string[];
  width?: number;
}) {
  const [draft, setDraft] = useState(value);
  const [saved, setSaved] = useState(value);
  const [problem, setProblem] = useState("");
  if (saved !== value) {
    setSaved(value);
    setDraft(value);
    setProblem("");
  }
  const edit = (text: string) => {
    setDraft(text);
    setProblem("");
  };
  const input: ComponentProps<"input"> = {
    placeholder,
    maxLength: 1000,
    style: { width },
    "aria-invalid": !!problem,
    onKeyDown(e) {
      if (e.nativeEvent.isComposing) return;
      if (e.key === "Enter") e.currentTarget.blur();
      if (e.key === "Escape" && (draft !== value || problem)) {
        e.stopPropagation();
        e.preventDefault();
        edit(value);
      }
    },
    onBlur() {
      const next = draft.trim();
      const reason = next === value ? undefined : check?.(next);
      if (reason) return setProblem(reason);
      setDraft(next);
      if (next !== value) save(next);
    },
  };
  return (
    <div className="pref-model">
      {options ? (
        <SuggestInput {...input} label={label} value={draft} suggestions={options} onValue={edit} />
      ) : (
        <input
          {...input}
          aria-label={label}
          value={draft}
          spellCheck={false}
          onChange={(e) => edit(e.target.value)}
        />
      )}
      {problem && <small role="alert">{problem}</small>}
    </div>
  );
}
/** Longer text that saves on blur and puts the saved value back on Escape. */
function ProseInput({
  label,
  value,
  placeholder,
  save,
}: {
  label: string;
  value: string;
  placeholder: string;
  save: (text: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  const [saved, setSaved] = useState(value);
  if (saved !== value) {
    setSaved(value);
    setDraft(value);
  }
  return (
    <div>
      <textarea
        className="pref-prose"
        aria-label={label}
        rows={3}
        maxLength={4000}
        {...{ placeholder }}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Escape" || e.nativeEvent.isComposing || draft === value) return;
          e.stopPropagation();
          e.preventDefault();
          setDraft(value);
        }}
        onBlur={() => {
          const next = draft.trim();
          setDraft(next);
          if (next !== value) save(next);
        }}
      />
    </div>
  );
}
export function NumberInput({
  label,
  value,
  min,
  max,
  save,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  save: (value: number) => void;
}) {
  return (
    <TextInput
      label={label}
      value={String(value)}
      width={72}
      check={(text) =>
        /^\d{1,9}$/.test(text) && +text >= min && +text <= max
          ? undefined
          : `Enter a whole number from ${min} to ${max}.`
      }
      save={(text) => save(+text)}
    />
  );
}

export type ControlProps = { controller: SettingsController; scope: Scope };
function Entries({ hidden, update }: { hidden: string[]; update: (hidden: string[]) => void }) {
  const [open, setOpen] = useState(false);
  const links = { pullRequests: "Pull requests", issues: "Issues", usage: "Usage" };
  return (
    <div
      className="pref-links"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(e) => {
        if (open && e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          setOpen(false);
          e.currentTarget.querySelector("button")?.focus();
        }
      }}
    >
      <button
        className="pref-action"
        aria-label="Navigation entries"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {3 - hidden.length} of 3 on
        <ChevronDown />
      </button>
      {open && (
        <div>
          {Object.entries(links).map(([id, title]) => (
            <label key={id}>
              {title}
              <input
                type="checkbox"
                checked={!hidden.includes(id)}
                onChange={(e) =>
                  update(e.target.checked ? hidden.filter((x) => x !== id) : [...hidden, id])
                }
              />
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

// document.fonts.check accepts names it has never seen. A font that is really there
// changes the width of a line next to at least one generic fallback.
function fontAvailable(name: string) {
  const context = document.createElement("canvas").getContext("2d");
  if (!context) return true;
  const width = (family: string) => {
    context.font = "72px " + family;
    return context.measureText("mmMWli10O@ ragged").width;
  };
  return ["monospace", "serif", "sans-serif"].some(
    (generic) => width(`"${name}", ${generic}`) !== width(generic),
  );
}
const codeFonts = ["Cascadia Code", "Cascadia Mono", "Consolas", "JetBrains Mono", "Menlo"];
const textFonts = ["Inter", "Segoe UI", "Arial", "Georgia", "Verdana"];

type ModelProps = { prefs: Preferences; update: (patch: PreferencePatch) => void };
export const models = {
  codex: ["gpt-6.3-astra", "gpt-6.2-sol"],
  claude: ["claude-opus-5-5", "claude-fable-5-2", "claude-sonnet-5-5"],
};
const checkModel = (text: string) =>
  text && !modelPattern.test(text) ? "Enter a valid model ID without spaces." : undefined;
export function ModelInput({
  title,
  value,
  save,
  provider,
}: {
  title: string;
  value: string;
  save: (value: string) => void;
  provider: keyof typeof models;
}) {
  return (
    <TextInput
      label={title + " default model"}
      value={value}
      placeholder="CLI default"
      options={models[provider]}
      check={checkModel}
      save={save}
    />
  );
}
function NewThreadModel({ prefs, update }: ModelProps) {
  const provider = prefs.defaultProvider;
  const key = provider === "codex" ? "codexModel" : "claudeModel";
  return (
    <div className="pref-stack">
      <Choice
        title="Default provider"
        options={{
          last: "Last used",
          ...Object.fromEntries(cliProviders.map((id) => [id, providerNames[id]])),
        }}
        value={provider}
        select={(value) => update({ defaultProvider: value as Preferences["defaultProvider"] })}
      />
      {(provider === "codex" || provider === "claude") && (
        <ModelInput
          title={provider === "codex" ? "Codex" : "Claude Code"}
          provider={provider}
          value={prefs[key]}
          save={(model) => update({ [key]: model })}
        />
      )}
      <Choice
        title="Reasoning effort"
        options={{ "": "Default effort", low: "Low", medium: "Medium", high: "High" }}
        value={prefs.effort}
        select={(value) => update({ effort: value as Preferences["effort"] })}
      />
    </div>
  );
}

function TextModel({ prefs, update }: ModelProps) {
  const provider = prefs.textProvider;
  const shown = provider === "thread" ? (["codex", "claude"] as const) : [provider];
  return (
    <div className="pref-stack">
      <Choice
        title="Text generation provider"
        options={{ thread: "The thread’s provider", codex: "Codex", claude: "Claude Code" }}
        value={provider}
        select={(value) => update({ textProvider: value as Preferences["textProvider"] })}
      />
      {shown.map((id) => {
        const key = id === "codex" ? "codexTextModel" : "claudeTextModel";
        return (
          <TextInput
            key={id}
            label={(id === "codex" ? "Codex" : "Claude Code") + " text model"}
            value={prefs[key]}
            placeholder={textModels[id]}
            options={[textModels[id], ...models[id]]}
            check={checkModel}
            save={(model) => update({ [key]: model })}
          />
        );
      })}
    </div>
  );
}

/** The settings one row edits. Font and model rows hold more than one. */
export function fieldKeys(field: Field): (keyof Preferences)[] {
  if (field.kind === "font") return [field.id, field.size];
  if (field.kind === "model") return ["defaultProvider", "effort"];
  if (field.kind === "textModel") return ["textProvider", "codexTextModel", "claudeTextModel"];
  return [field.id];
}

export function FieldControl({ field, controller, scope }: ControlProps & { field: Field }) {
  const { id, title, description } = field;
  const [warning, warn] = useState("");
  const { stored } = controller;
  const prefs = resolvePreferences(stored, scope);
  const keys = fieldKeys(field);
  const changed = keys.some((key) =>
    scope === "project" ? Object.hasOwn(stored.project, key) : !sameValue(prefs[key], defaults[key]),
  );
  const update = (patch: PreferencePatch) => {
    warn("");
    controller.write(scope, patch);
  };
  const set = (value: Preferences[keyof Preferences]) => update({ [id]: value } as PreferencePatch);
  function reset() {
    update(Object.fromEntries(keys.map((key) => [key, scope === "project" ? null : defaults[key]])));
  }
  async function select(value: string) {
    if (id === "notificationMode") {
      warn("");
      try {
        await enableAlerts(value);
      } catch (error) {
        warn(String(error));
        return;
      }
    }
    set(value as Preferences[keyof Preferences]);
  }
  function control() {
    switch (field.kind) {
      case "switch":
        return <Switch title={title} value={prefs[field.id]} update={set} />;
      case "choice":
        return <Choice title={title} options={field.options} value={prefs[field.id]} select={select} />;
      case "slider": {
        const value = prefs[field.id];
        const [min, max] = ranges[field.id];
        return (
          <>
            <output>{value || !field.zero ? value + field.unit : field.zero}</output>
            <input
              type="range"
              {...{ min, max, value }}
              step={field.step}
              aria-label={title}
              onChange={(e) => set(+e.target.value)}
            />
          </>
        );
      }
      case "number": {
        const [min, max] = ranges[field.id];
        return (
          <>
            <NumberInput label={title} value={prefs[field.id]} {...{ min, max }} save={set} />
            <span className="pref-unit">{field.unit}</span>
          </>
        );
      }
      case "text":
        return (
          <TextInput
            label={title}
            value={prefs[field.id]}
            placeholder={field.placeholder}
            check={(text) => textProblem(field.id, text)}
            save={set}
          />
        );
      case "font": {
        const [min, max] = ranges[field.size];
        const sizes = Array.from({ length: max - min + 1 }, (_, i) => min + i);
        return (
          <>
            <TextInput
              label={title}
              value={prefs[field.id]}
              placeholder={field.placeholder}
              options={field.id === "interfaceFont" || field.id === "promptFont" ? textFonts : codeFonts}
              check={(text) =>
                text && (!fontPattern.test(text) || !fontAvailable(text))
                  ? "This font is not installed."
                  : undefined
              }
              save={set}
            />
            <Choice
              title={title + " size"}
              options={Object.fromEntries(sizes.map((size) => [size, size + " px"]))}
              value={String(prefs[field.size])}
              select={(value) => update({ [field.size]: +value })}
            />
          </>
        );
      }
      case "shell":
        return <DefaultShell found={controller.foundShells} prefs={prefs} update={update} />;
      case "entries":
        return <Entries hidden={prefs[field.id]} update={set} />;
      case "model":
        return <NewThreadModel {...{ prefs, update }} />;
      case "textModel":
        return <TextModel {...{ prefs, update }} />;
      case "globalKey":
        return (
          <SnapShotKey
            {...{ title }}
            value={prefs[field.id]}
            pairs={field.id === "snapShotKey"}
            bindings={prefs.bindings}
            save={set}
          />
        );
    }
  }
  return (
    <Row
      {...{ id, title }}
      description={warning || description}
      reset={changed ? reset : undefined}
      below={
        field.kind === "snooze" ? (
          <SnoozeEditor presets={prefs.snoozePresets} format={prefs.timeFormat} save={set} />
        ) : field.kind === "shells" ? (
          <ShellEditor found={controller.foundShells} prefs={prefs} update={update} />
        ) : field.kind === "prose" ? (
          <ProseInput label={title} value={prefs[field.id]} placeholder={field.placeholder} save={set} />
        ) : undefined
      }
    >
      {control()}
    </Row>
  );
}
