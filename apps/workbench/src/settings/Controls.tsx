import { useEffect, useState, type ComponentProps, type ReactNode } from "react";
import { ChevronDown, ChevronRight, Undo2 } from "@w-code/icons";
import {
  type PreferencePatch,
  type Preferences,
  type Scope,
  accountPattern,
  baseline,
  fontPattern,
  isTextApi,
  modelPattern,
  ranges,
  resolvePreferences,
  sameValue,
  sharedKeys,
  textModels,
} from "@w-code/preferences";
import type { Access } from "@w-code/agents/access";
import { cliProviders, providerNames } from "@w-code/agents/providers";
import { validSearchUrl } from "@w-code/browser/types";
import { allowsAccess, allowsProvider, isDecided } from "@w-code/policy";
import type { TextApi } from "@w-code/protocol";
import { call } from "../app/api";
import { t } from "../i18n";
import { Held, ManagedBy, usePolicy } from "../policy/Managed";
import { Select, SuggestInput } from "../ui/Select";
import type { Field, TextKey } from "./catalog";
import type { SettingsController } from "./preferences";
import { enableAlerts } from "./notifications";
import { SnapShotKey } from "./SnapShotKey";
import { DeviceMachines } from "./DeviceMachines";
import { DefaultShell, ShellEditor } from "./Shells";
import { NestingPatterns } from "./NestingPatterns";
import { RowLayoutEditor } from "./RowLayout";
import { SnoozeEditor } from "./Snooze";

export function Group({
  title,
  hideTitle,
  action,
  description,
  children,
}: {
  title: string;
  hideTitle?: boolean;
  description?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section>
      <div className={hideTitle ? "pref-hidden" : "pref-heading"}>
        <h2>{title}</h2>
        {action}
      </div>
      {description && <p className="pref-about">{description}</p>}
      <div className="pref-group">{children}</div>
    </section>
  );
}
export function Row({
  id,
  icon,
  title,
  description,
  reset,
  resetTip = t("Reset to default"),
  mark,
  below,
  children,
}: {
  id: string;
  icon?: ReactNode;
  title: string;
  description?: ReactNode;
  reset?: () => void;
  resetTip?: string;
  /** Says where the value comes from, after the title. */
  mark?: ReactNode;
  /** Wider content under the row, such as a list editor. */
  below?: ReactNode;
  children?: ReactNode;
}) {
  const heading = (
    <h3>
      {icon}
      {title}
      {reset && (
        <button data-tip={resetTip} aria-label={t("Reset {title}", { title })} onClick={reset}>
          <Undo2 />
        </button>
      )}
    </h3>
  );
  return (
    <div id={"pref-" + id} tabIndex={-1} className={below ? "pref-row pref-tall" : "pref-row"}>
      <div>
        {mark ? (
          <div className="pref-marked">
            {heading}
            {mark}
          </div>
        ) : (
          heading
        )}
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
        {t("Advanced")}
      </button>
      {open && children}
    </>
  );
}
export function Choice({
  title,
  value,
  shown,
  options,
  select,
}: {
  title: string;
  value: string;
  shown?: string;
  options: Record<string, string>;
  select: (value: string) => void;
}) {
  return (
    <div className="pref-choice">
      <Select label={title} {...{ value, shown }} options={Object.entries(options)} onChange={select} />
    </div>
  );
}
export function Switch({
  title,
  value,
  update,
  small,
  disabled,
}: {
  title: string;
  value: boolean;
  update: (value: boolean) => void;
  small?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      role="switch"
      aria-label={title}
      aria-checked={value}
      data-small={small}
      disabled={disabled}
      onClick={() => update(!value)}
    >
      <span />
    </button>
  );
}
function textProblem(id: TextKey, text: string) {
  if (!text) return;
  if (id === "onePasswordAccount")
    return accountPattern.test(text) ? undefined : t("Enter an account that op account list shows.");
  if (id === "browserSearchUrl")
    return validSearchUrl(text)
      ? undefined
      : t("Enter a web address with %s where the words go, like https://example.com/?q=%s.");
  if (id === "branchPrefix")
    return /^-|[\s~^:?*[\\]|\.\.|\/\//.test(text)
      ? t("Use characters that Git allows in a branch name.")
      : undefined;
  if (!/^(~($|[\\/])|[a-z]:[\\/]|[\\/])/i.test(text))
    return t("Enter a full path, or one that starts with ~/.");
}

/** A text box that saves on Enter or blur and puts the saved value back on Escape. */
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
          : t("Enter a whole number from {min} to {max}.", { min, max })
      }
      save={(text) => save(+text)}
    />
  );
}

export type ControlProps = { controller: SettingsController; scope: Scope };
function Entries({ hidden, update }: { hidden: string[]; update: (hidden: string[]) => void }) {
  const [open, setOpen] = useState(false);
  const links = { pullRequests: t("Pull requests"), issues: t("Issues"), usage: t("Usage") };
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
        aria-label={t("Navigation entries")}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {t("{shown} of {all} on", { shown: 3 - hidden.length, all: 3 })}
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
  text && !modelPattern.test(text) ? t("Enter a valid model ID without spaces.") : undefined;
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
      label={t("{agent} default model", { agent: title })}
      value={value}
      placeholder={t("CLI default")}
      options={models[provider]}
      check={checkModel}
      save={save}
    />
  );
}
function NewThreadModel({ prefs, update }: ModelProps) {
  const policy = usePolicy();
  const provider = prefs.defaultProvider;
  const key = provider === "codex" ? "codexModel" : "claudeModel";
  return (
    <div className="pref-stack">
      <Held when={isDecided(policy, "defaultProvider")}>
        <Choice
          title={t("Default provider")}
          options={{
            last: t("Last used"),
            ...Object.fromEntries(
              cliProviders
                .filter((id) => allowsProvider(policy, id) || id === provider)
                .map((id) => [id, providerNames[id]]),
            ),
          }}
          value={provider}
          select={(value) => update({ defaultProvider: value as Preferences["defaultProvider"] })}
        />
      </Held>
      {(provider === "codex" || provider === "claude") && (
        <Held when={isDecided(policy, key)}>
          <ModelInput
            title={provider === "codex" ? "Codex" : "Claude Code"}
            provider={provider}
            value={prefs[key]}
            save={(model) => update({ [key]: model })}
          />
        </Held>
      )}
      <Held when={isDecided(policy, "effort")}>
        <Choice
          title={t("Reasoning effort")}
          options={{
            "": t("Default effort"),
            low: t("Low"),
            medium: t("Medium"),
            high: t("High"),
          }}
          value={prefs.effort}
          select={(value) => update({ effort: value as Preferences["effort"] })}
        />
      </Held>
    </div>
  );
}

function TextModel({ prefs, update }: ModelProps) {
  const policy = usePolicy();
  const [apis, setApis] = useState<TextApi[]>([]);
  const off = !!policy?.limits.providers;
  useEffect(() => {
    if (off) return;
    let active = true;
    // Without the list the agents can still be chosen.
    call("textApis").then(
      (found) => active && setApis(found),
      () => {},
    );
    return () => {
      active = false;
    };
  }, [off]);
  const chosen = prefs.textProvider;
  const api = apis.find((item) => item.id === chosen);
  // A generator that was removed leaves the thread's provider.
  const provider = isTextApi(chosen) ? "thread" : chosen;
  const shown = api ? [] : provider === "thread" ? (["codex", "claude"] as const) : [provider];
  return (
    <div className="pref-stack">
      <Held when={isDecided(policy, "textProvider")}>
        <Choice
          title={t("Text generation provider")}
          options={{
            thread: t("The thread’s provider"),
            codex: "Codex",
            claude: "Claude Code",
            ...Object.fromEntries(apis.map((item) => [item.id, `${item.label} · ${item.model}`])),
          }}
          value={api?.id ?? provider}
          select={(value) => update({ textProvider: value as Preferences["textProvider"] })}
        />
      </Held>
      {shown.map((id) => {
        const key = id === "codex" ? "codexTextModel" : "claudeTextModel";
        return (
          <Held key={id} when={isDecided(policy, key)}>
            <TextInput
              label={t("{agent} text model", { agent: id === "codex" ? "Codex" : "Claude Code" })}
              value={prefs[key]}
              placeholder={textModels[id]}
              options={[textModels[id], ...models[id]]}
              check={checkModel}
              save={(model) => update({ [key]: model })}
            />
          </Held>
        );
      })}
    </div>
  );
}

function GuideModel({ prefs, update }: ModelProps) {
  const policy = usePolicy();
  const provider = prefs.guideProvider;
  const usual =
    provider !== "text" &&
    (prefs[provider === "codex" ? "codexTextModel" : "claudeTextModel"] || textModels[provider]);
  return (
    <div className="pref-stack">
      <Held when={isDecided(policy, "guideProvider")}>
        <Choice
          title={t("Review guide provider")}
          options={{ text: t("Same as other texts"), codex: "Codex", claude: "Claude Code" }}
          value={provider}
          select={(value) =>
            update({ guideProvider: value as Preferences["guideProvider"], guideModel: "" })
          }
        />
      </Held>
      {provider !== "text" && usual && (
        <Held when={isDecided(policy, "guideModel")}>
          <TextInput
            label={t("Review guide model")}
            value={prefs.guideModel}
            placeholder={usual}
            options={[...new Set([usual, ...models[provider]])]}
            check={checkModel}
            save={(guideModel) => update({ guideModel })}
          />
        </Held>
      )}
    </div>
  );
}

/** The settings one row edits. Font and model rows hold more than one. */
export function fieldKeys(field: Field): (keyof Preferences)[] {
  if (field.kind === "font") return [field.id, field.size];
  if (field.kind === "model") return ["defaultProvider", "effort"];
  if (field.kind === "guideModel") return ["guideProvider", "guideModel"];
  if (field.kind === "textModel") return ["textProvider", "codexTextModel", "claudeTextModel"];
  return [field.id];
}

export function FieldControl({ field, controller, scope }: ControlProps & { field: Field }) {
  const { id } = field;
  const title = t(field.title);
  const [warning, warn] = useState("");
  const { stored } = controller;
  const prefs = resolvePreferences(stored, scope);
  const { policy } = stored;
  const base = baseline(policy);
  const shownKeys = fieldKeys(field);
  const decided = shownKeys.filter((key) => isDecided(policy, key));
  const keys = shownKeys.filter((key) => !decided.includes(key));
  const members = scope === "project" ? controller.members.map(controller.storedOf) : [];
  const mixed = members.some((member) => {
    const other = resolvePreferences(member);
    return shownKeys.some((key) => !sameValue(other[key], prefs[key]));
  });
  const changed = keys.some((key) =>
    scope === "project"
      ? members.some((member) => Object.hasOwn(member.project, key))
      : sharedKeys.has(key)
        ? Object.hasOwn(stored.device, key)
        : !sameValue(prefs[key], base[key]),
  );
  const suggested =
    scope === "project" &&
    keys.some(
      (key) =>
        Object.hasOwn(stored.shared ?? {}, key) &&
        !Object.hasOwn({ ...policy?.settings, ...stored.device, ...stored.project }, key),
    );
  const update = (patch: PreferencePatch) => {
    warn("");
    controller.write(scope, patch);
  };
  const set = (value: Preferences[keyof Preferences]) => update({ [id]: value } as PreferencePatch);
  function reset() {
    // A saved default would still go before what a project suggests.
    const inherits = (key: keyof Preferences) => scope === "project" || sharedKeys.has(key);
    update(Object.fromEntries(keys.map((key) => [key, inherits(key) ? null : base[key]])));
  }
  async function select(value: string) {
    if (id === "notificationMode") {
      warn("");
      try {
        await enableAlerts(value);
      } catch (error) {
        warn(error instanceof Error ? t(error.message) : String(error));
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
        return (
          <Choice
            title={title}
            options={Object.fromEntries(
              Object.entries(field.options)
                .filter(([value]) => id !== "defaultAccess" || allowsAccess(policy, value as Access))
                .map(([value, label]) => [value, t(label)]),
            )}
            value={mixed ? "" : prefs[field.id]}
            shown={mixed ? t("Mixed") : undefined}
            select={select}
          />
        );
      case "slider": {
        const value = prefs[field.id];
        const [min, max] = ranges[field.id];
        return (
          <>
            <output>{value || !field.zero ? value + field.unit : t(field.zero)}</output>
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
            <span className="pref-unit">{t(field.unit)}</span>
          </>
        );
      }
      case "text":
        return (
          <TextInput
            label={title}
            value={prefs[field.id]}
            placeholder={t(field.placeholder)}
            check={(text) => textProblem(field.id, text)}
            save={set}
          />
        );
      case "font": {
        const [min, max] = ranges[field.size];
        const sizes = Array.from({ length: max - min + 1 }, (_, i) => min + i);
        return (
          <>
            <Held when={isDecided(policy, field.id)}>
              <TextInput
                label={title}
                value={prefs[field.id]}
                placeholder={t(field.placeholder)}
                options={
                  field.id === "interfaceFont" || field.id === "promptFont" ? textFonts : codeFonts
                }
                check={(text) =>
                  text && (!fontPattern.test(text) || !fontAvailable(text))
                    ? t("This font is not installed.")
                    : undefined
                }
                save={set}
              />
            </Held>
            <Held when={isDecided(policy, field.size)}>
              <Choice
                title={t("{font} size", { font: title })}
                options={Object.fromEntries(sizes.map((size) => [size, size + " px"]))}
                value={String(prefs[field.size])}
                select={(value) => update({ [field.size]: +value })}
              />
            </Held>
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
      case "guideModel":
        return <GuideModel {...{ prefs, update }} />;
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
      description={
        <>
          {warning || t(field.description)}
          {suggested && " " + t("The project’s w.json sets this.")}
          {mixed && " " + t("The checkouts of this project differ here.")}
          {policy && decided.length > 0 && <ManagedBy policy={policy} />}
        </>
      }
      reset={changed ? reset : undefined}
      below={
        field.kind === "rowLayout" ? (
          <Held when={!keys.length}>
            <RowLayoutEditor layout={prefs.sidebarRowLayout} save={set} />
          </Held>
        ) : field.kind === "snooze" ? (
          <Held when={!keys.length}>
            <SnoozeEditor presets={prefs.snoozePresets} format={prefs.timeFormat} save={set} />
          </Held>
        ) : field.kind === "shells" ? (
          <Held when={!keys.length}>
            <ShellEditor found={controller.foundShells} prefs={prefs} update={update} />
          </Held>
        ) : field.kind === "deviceMachines" ? (
          <Held when={!keys.length}>
            <DeviceMachines machines={prefs.deviceMachines} save={set} />
          </Held>
        ) : field.kind === "nesting" ? (
          <Held when={!keys.length}>
            <NestingPatterns title={title} patterns={prefs[field.id]} save={set} />
          </Held>
        ) : field.kind === "prose" ? (
          <Held when={!keys.length}>
            <ProseInput
              label={title}
              value={prefs[field.id]}
              placeholder={t(field.placeholder)}
              save={set}
            />
          </Held>
        ) : undefined
      }
    >
      <Held when={shownKeys.length === 1 && !keys.length}>{control()}</Held>
    </Row>
  );
}
