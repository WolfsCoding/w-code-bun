import { SourceModel } from "./SourceModel";
import { Button } from "../ui/Button";
import { useState, type ComponentProps, type ReactNode } from "react";
import { Minus, Plus, ChartNoAxesColumn, ChevronDown, ChevronRight, CircleDot, GitPullRequest, Undo2 } from "@w-code/icons";
import {
  type PreferencePatch,
  type Preferences,
  type Scope,
  accountPattern,
  baseline,

  modelPattern,
  ranges,
  resolvePreferences,
  sameValue,
  sharedKeys,
  textModels,
} from "@w-code/preferences";
import type { Access } from "@w-code/agents/access";
import { permissionModes } from "../chat/permissions";
import { pastedPath } from "../projects/paths";
import { DefaultModel, defaultModelKeys } from "./DefaultModel";
import { ThreadNumber } from "./ThreadNumber";
import { validSearchUrl } from "@w-code/browser/types";
import { ViewportControl } from "../browser/ViewportControl";
import { allowsAccess, isDecided } from "@w-code/policy";
import { t } from "../i18n";
import { Held, ManagedBy, usePolicy } from "../policy/Managed";
import { Checkbox } from "../ui/Checkbox";
import { Select, SuggestInput } from "../ui/Select";
import { Slider } from "../ui/Slider";
import { Switch } from "../ui/Switch";
import { TextArea, TextField } from "../ui/TextField";
import type { Field, TextKey } from "./catalog";
import type { SettingsController } from "./preferences";
import { enableAlerts } from "./notifications";
import { SnapShotKey } from "./SnapShotKey";

import { DefaultShell, ShellEditor } from "./Shells";
import { NestingPatterns } from "./NestingPatterns";
import {RowLayoutDialog} from "./RowLayout";
import {DetailPicker} from "../threads/DetailOptions";
import {channel} from "../threadbar/Stage";
import { FontInput, FontPreview, PanelPreview } from "./AppearancePreviews";
import { sameSnoozes, SnoozeEditor } from "./Snooze";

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
  resetLabel,
  unavailable,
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
  resetLabel?: string;
  unavailable?: string;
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
        <button data-tip={resetTip} aria-label={resetLabel ?? t("Reset {title}", { title })} onClick={reset}>
          <Undo2 />
        </button>
      )}
    </h3>
  );
  return (
    <div id={"pref-" + id} tabIndex={-1} className={below ? "pref-row pref-tall" : "pref-row"}
      aria-disabled={unavailable ? true : undefined} data-tip={unavailable}>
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
  disabled,
  hideIndicator,
  align,
  options,
  select,
}: {
  title: string;
  value: string;
  shown?: string;
  disabled?: boolean;
  hideIndicator?: boolean;
  align?: "start" | "end";
  options: Record<string, string>;
  select: (value: string) => void;
}) {
  return (
    <div className="pref-choice">
      <Select label={title} {...{ value, shown, disabled, hideIndicator, align }} options={Object.entries(options)} onChange={select} />
    </div>
  );
}
export function textProblem(id: TextKey, text: string) {
  if (!text) return;
  if (id === "addProjectFolder") return;
  if (id === "onePasswordAccount")
    return accountPattern.test(text) ? undefined : t("Enter an account that op account list shows.");
  if (id === "browserSearchUrl") return;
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
  normalize,
  maxLength = 1000,
}: {
  label: string;
  value: string;
  placeholder?: string;
  /** Returns why the text cannot be saved. */
  check?: (text: string) => string | undefined;
  save: (text: string) => void;
  options?: string[];
  width?: number;
  normalize?: (previous: string, next: string) => string;
  maxLength?: number;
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
    maxLength,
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
        <SuggestInput
          {...input}
          size="sm"
          label={label}
          value={draft}
          suggestions={options}
          onValue={edit}
        />
      ) : (
        <TextField
          {...input}
          size="sm"
          aria-label={label}
          value={draft}
          spellCheck={false}
          dir={normalize ? "ltr" : undefined}
          onChange={(e) => edit(normalize ? normalize(draft, e.target.value) : e.target.value)}
        />
      )}
      {problem && <small role="alert">{problem}</small>}
    </div>
  );
}
/** Longer text that saves on blur and puts the saved value back on Escape. */
export function ProseInput({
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
      <TextArea
        aria-label={label}
        rows={4}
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
  mixed,
  label,
  value,
  min,
  max,
  save,
}: {
  label: string;
  mixed?: boolean;
  value: number;
  min: number;
  max: number;
  save: (value: number) => void;
}) {
  return (
    <TextInput
      label={label}
      value={mixed ? "" : String(value)}
      placeholder={mixed ? t("Mixed") : undefined}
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
  const links = [
    ["pullRequests", t("Pull requests"), GitPullRequest],
    ["issues", t("Issues"), CircleDot],
    ["usage", t("Usage"), ChartNoAxesColumn],
  ] as const;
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
          {links.map(([id, title, Icon]) => (
            <label key={id}>
              <Icon aria-hidden />
              {title}
              <Checkbox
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

/** The settings one row edits. Font and model rows hold more than one. */
export function fieldKeys(field: Field): (keyof Preferences)[] {
  if (field.id === "browserSearch") return ["browserSearch", "browserSearchUrl"];
  if (field.kind === "font") return [field.id, field.size];
  if (field.kind === "model" && field.id === "defaultProvider") return [...defaultModelKeys];
  if (field.id === "autoSettleInactive") return ["autoSettleInactive", "autoSettleDays"];
  if (field.id === "commitStyle") return ["commitStyle", "commitInstructions", "pullInstructions"];
  if (field.kind === "guideModel") return ["guideProvider", "guideModel", "guideAccount", "guideEffort"];
  if (field.kind === "textModel") return ["textProvider", "textAccount", "textEffort", "codexTextModel", "claudeTextModel"];
  return [field.id];
}

export function FieldControl({
  field,
  controller,
  scope,
  unavailable,
}: ControlProps & { field: Field; unavailable?: string }) {
  const { id } = field;
  const title = t(field.title);
  const modifier = navigator.platform.startsWith("Mac") ? "⌘" : "Ctrl";
  const [warning, warn] = useState("");
  const generalChoice =
    ["notificationMode", "projectOrder", "language", "timeFormat", "confirmQuit"].includes(id);
  const [requesting, setRequesting] = useState(false);
  const { stored } = controller;
  const prefs = resolvePreferences(stored, scope);
  const { policy } = stored;
  const base = baseline(policy);
  let description = field.description;
  if (scope === "project" && id === "defaultAutoPull")
    description =
      "Keeps this project's default branch current when the checkout has no local changes or commits.";
  if (scope === "project" && id === "pullRequestMergeMethod")
    description = "Pull requests in this project start with this method.";
  if (id === "commitStyle" && prefs.commitStyle === "custom")
    description = "Your instructions shape commit messages and pull request titles and descriptions.";
  if (id === "commitStyle" && prefs.commitStyle === "conventional")
    description = "Conventional Commit prefixes, with short pull request titles and descriptions.";
  if (id === "agentBrowser" && scope === "project")
    description =
      "Allow agents in this project to use the shared browser. Applies when the agent session next starts.";
  if (id === "environmentIdentificationMode") {
    const custom = !!prefs.customThemes[controller.activeTheme.id];
    const art = prefs.environmentIdentificationMode;
    if (custom && (art.endsWith("-artwork") || (channel && art === "artwork")))
      description = channel
        ? "Only built-in themes show artwork, so this theme shows the version pill."
        : "Only built-in themes show artwork.";
    else if (channel) description = "Choose how Dev and Nightly environments are identified.";
  }
  if (id === "followUpBehavior") description = field.descriptions?.[prefs.sendShortcut] ?? description;
  if (id === "sideThreadOpenTarget")
    description = field.descriptions?.[prefs.sideThreadOpenTarget] ?? description;
  const shownKeys = fieldKeys(field);
  const decided = shownKeys.filter((key) => isDecided(policy, key));
  const keys = shownKeys.filter((key) => !decided.includes(key));
  const members = scope === "project" ? controller.members.map(controller.storedOf) : [];
  const mixed = members.some((member) => {
    const other = resolvePreferences(member);
    return shownKeys.some((key) => !sameValue(other[key], prefs[key]));
  });
  if (id === "defaultProvider") {
    if (scope === "project") description = "Model for new threads in this project.";
    else if (prefs.defaultProvider === "last")
      description = "Default model for new threads, selected automatically. Projects can override it.";
  }
  if (id === "defaultAccess" && scope === "project")
    description = "Permissions for new threads in this project.";
  if (id === "threadStart" && scope === "project")
    description = "Where new threads in this project start.";
  if (id === "streaming") {
    if (mixed) description = "The selected targets use different streaming modes.";
    else if (prefs.streaming === "turn") description = "Text appears once the agent finishes its turn.";
    else if (prefs.streaming === "live") description = "Show text as it arrives.";
  }
  const changed = keys.some((key) =>
    scope === "project"
      ? members.some((member) => Object.hasOwn(member.project, key))
      : sharedKeys.has(key)
        ? Object.hasOwn(stored.device, key)
        : key === "snoozePresets"
          ? !sameSnoozes(prefs[key], base[key])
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
  const set = (value: Preferences[keyof Preferences]) => {
    if (id === "autoSettleInactive" && typeof value === "boolean" && keys.includes("autoSettleDays"))
      return update({ autoSettleInactive: value, autoSettleDays: 7 });
    update({ [id]: value } as PreferencePatch);
  };
  function reset() {
    // A saved default would still go before what a project suggests.
    const inherits = (key: keyof Preferences) => scope === "project" || sharedKeys.has(key);
    update(Object.fromEntries(keys.map((key) => [key, inherits(key) ? null : base[key]])));
  }
  async function select(value: string) {
    if (id === "notificationMode") {
      warn("");
      setRequesting(true);
      try {
        await enableAlerts(value);
      } catch (error) {
        warn(error instanceof Error ? t(error.message) : String(error));
        return;
      } finally {
        setRequesting(false);
      }
    }
    set(value as Preferences[keyof Preferences]);
  }
  function control() {
    switch (field.kind) {
      case "switch":
        return (
          <Switch
            label={
              id === "composerContext"
                ? t("Keep composer context visible in active threads")
                : id === "providerUpdateChecks"
                ? t("Check provider versions")
                : id === "defaultAutoPull"
                  ? t("Default automatic pull")
                  : id === "reviewGuidesEnabled"
                    ? t("Review guides")
                    : id === "hideWhitespace"
                      ? t("Hide whitespace changes by default")
                      : title
            }
            checked={mixed ? false : prefs[field.id]}
            mixed={mixed}
            onChange={set}
            disabled={!!unavailable || (id === "alertsWhenNeeded" && prefs.notificationMode === "off")}
          />
        );
      case "details":
        return <DetailPicker layout={prefs.threadDetails} save={set} />;
      case "rowLayout":
        return (
          <RowLayoutDialog
            layout={prefs.sidebarRowLayout}
            save={set}
            reset={changed ? reset : undefined}
          />
        );
      case "viewport":
        return <ViewportControl disabled={!!unavailable} value={prefs.browserSize} save={set} />;
      case "numericChoice":
        return (
          <Choice
            title={title}
            options={field.options}
            value={String(prefs[field.id])}
            hideIndicator
            align="end"
            disabled={!!unavailable}
            shown={field.id === "browserZoom" ? prefs.browserZoom + "%" : undefined}
            select={(value) => set(Number(value))}
          />
        );
      case "choice":
        if (id === "defaultAccess")
          return (
            <Select
              align="end"
              label={t("Default permissions")}
              value={mixed ? "" : prefs.defaultAccess}
              shown={mixed ? t("Mixed") : undefined}
              options={(Object.keys(permissionModes) as Access[])
                .filter((mode) => allowsAccess(policy, mode))
                .map((mode) => {
                  const { icon: Icon, label, description } = permissionModes[mode];
                  return [
                    mode,
                    t(label),
                    <Icon aria-hidden="true" />,
                    { detail: t(description) },
                  ] as const;
                })}
              onChange={select}
            />
          );
        if (id === "environmentIdentificationMode" && channel) {
          const other = channel === "Dev" ? "Nightly" : "Dev";
          return (
            <Choice
              title={title}
              value={prefs.environmentIdentificationMode}
              options={{
                artwork: t(channel === "Dev" ? "Dev artwork" : "Nightly artwork"),
                [other.toLowerCase() + "-artwork"]: t(
                  channel === "Dev" ? "Nightly artwork" : "Dev artwork",
                ),
                pill: t("Version pill"),
                none: t("None"),
              }}
              select={select}
            />
          );
        }
        return (
          <Choice
            title={
              id === "pullRequestMergeMethod"
                ? t("Default pull request merge method")
                : id === "threadStart"
                  ? t("Default workspace")
                  : title
            }
            disabled={requesting || !!unavailable}
            hideIndicator={
              generalChoice || id === "streaming" || id.startsWith("browser") || id === "diffLayout" || id === "diffFiles"
            }
            align={
              id === "streaming" ||
              id === "threadStart" ||
              id.startsWith("browser") ||
              generalChoice ||
              [
                "sendShortcut",
                "followUpBehavior",
                "sideThreadOpenTarget",
                "fileLinks",
                "toolCalls",
                "announcements",
                "environmentIdentificationMode",
                "htmlPreviewWidth",
                "chatWidth",
                "effortDisplay",
              ].includes(id) ||
              id === "diffLayout" ||
              id === "diffFiles" ||
              id === "diffColors"
                ? "end"
                : "start"
            }
            options={Object.fromEntries(
              Object.entries(field.options).map(([value, label]) => [value, t(label, { modifier })]),
            )}
            value={mixed ? "" : prefs[field.id]}
            shown={
              mixed
                ? t("Mixed")
                : id === "chatWidth" && prefs.chatWidth === "comfortable"
                  ? t("Comfortable")
                  : id === "htmlPreviewWidth" && prefs.htmlPreviewWidth === "chat"
                    ? t("Match chat")
                    : id === "effortDisplay" && prefs.effortDisplay === "word"
                      ? t("Word")
                      : id === "diffColors" && prefs.diffColors === "red-green"
                        ? t("Red & green")
                        : id === "diffLayout" && prefs.diffLayout === "auto"
                          ? t("Automatic")
                          : undefined
            }
            select={select}
          />
        );
      case "slider": {
        const value = prefs[field.id];
        const [min, max] = ranges[field.id];
        return (
          <>
            {id === "panelAnimations" && <PanelPreview />}
            <output>{value || !field.zero ? value + field.unit : t(field.zero)}</output>
            <Slider
              {...{ min, max, value }}
              step={field.step}
              style={{ "--progress": (value - min) / (max - min) } as React.CSSProperties}
              aria-label={id === "panelAnimations" ? t("Panel animation duration") : title}
              onChange={(e) => set(+e.target.value)}
            />
          </>
        );
      }
      case "number": {
        const [min, max] = ranges[field.id];
        if (field.id === "autoSettleDays")
          return <ThreadNumber label={title} value={prefs.autoSettleDays} max={max} save={set} />;
        return (
          <>
            {field.step && (
              <Button
                size="icon-xs"
                variant="outline"
                aria-label={t("Decrease provider health check interval")}
                disabled={prefs[field.id] <= min}
                onClick={() => set(Math.max(min, prefs[field.id] - field.step!))}
              >
                <Minus />
              </Button>
            )}
            <NumberInput label={title} value={prefs[field.id]} {...{ min, max }} save={set} />
            {field.step && (
              <Button
                size="icon-xs"
                variant="outline"
                aria-label={t("Increase provider health check interval")}
                disabled={prefs[field.id] >= max}
                onClick={() => set(Math.min(max, prefs[field.id] + field.step!))}
              >
                <Plus />
              </Button>
            )}
            <span className="pref-unit">
              {t(field.unit === "seconds" && prefs[field.id] === 1 ? "second" : field.unit)}
            </span>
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
            normalize={id === "addProjectFolder" ? pastedPath : undefined}
            maxLength={field.id === "browserSearchUrl" ? 2048 : undefined}
            save={set}
          />
        );
      case "font": {
        const [min, max] = ranges[field.size];
        const bounds =
          field.id === "terminalFont" ? [8, 20] : field.id === "codeFont" ? [10, 18] : [12, 20];
        // Keep displaying any size saved by older builds.
        const sizes = Array.from({ length: max - min + 1 }, (_, i) => min + i).filter(
          (size) => (size >= bounds[0] && size <= bounds[1]) || size === prefs[field.size],
        );
        return (
          <>
            <Held when={isDecided(policy, field.id)}>
              <FontInput
                label={title}
                value={prefs[field.id]}
                placeholder={id === "promptFont" ? prefs.interfaceFont || "Inter" : t(field.placeholder)}
                mono={id === "codeFont" || id === "terminalFont"}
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
      case "textModel":
        return (
          <DefaultModel
            {...{ prefs, mixed, update }}
            kind={field.id}
            setFavorites={(favoriteModels) => controller.write("device", { favoriteModels })}
          />
        );
      case "guideModel":
      case "writerModel":
        return (
          <SourceModel
            guide={field.kind === "guideModel"}
            {...{ prefs, update, mixed }}
            setFavorites={(favoriteModels) => controller.write("device", { favoriteModels })}
          />
        );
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
      {...{ id, title, unavailable }}
      resetLabel={field.resetLabel && t(field.resetLabel)}
      description={
        <>
          {warning || t(description, { modifier })}
          {id === "browserSearchUrl" && !validSearchUrl(prefs.browserSearchUrl) && (
            <span className="policy-note" role="status">
              {t("Enter an http or https URL containing %s. Searches use DuckDuckGo until then.")}
            </span>
          )}
          {suggested && " " + t("The project’s w.json sets this.")}
          {mixed && " " + t("The checkouts of this project differ here.")}
          {policy && decided.length > 0 && <ManagedBy policy={policy} />}
        </>
      }
      reset={
        !unavailable &&
        changed &&
        ![
          "resumeAfterLimits",
          "snoozeAfterLimits",
          "autoSettleDays",
          ...(scope === "project" ? [] : ["autoSettleKeepPulls"]),
          "browserSearchUrl",
          "browserRecordingShowKeyPresses",
          "browserRecordingShowMousePresses",
          "notificationMode",
          "alertsWhenNeeded",
          "notifications",
          "hostRequestNotificationsEnabled",
        ].includes(id)
          ? reset
          : undefined
      }
      below={
        id === "commitStyle" && prefs.commitStyle === "custom" ? (
          <Held when={!keys.includes("commitInstructions")}>
            <ProseInput
              label={t("Custom commit and pull request instructions")}
              value={mixed ? "" : prefs.commitInstructions || prefs.pullInstructions}
              placeholder={t(
                mixed
                  ? "Mixed. Enter instructions to apply to all selected targets."
                  : "Keep commit subjects under 60 characters. Keep pull request descriptions short and plain.",
              )}
              save={(commitInstructions) => update({ commitInstructions, pullInstructions: "" })}
            />
          </Held>
        ) : field.kind === "font" && (field.id !== "interfaceFont" || !prefs.separateFonts) ? (
          <FontPreview id={field.id} prefs={prefs} look={controller.look} />
        ) : field.kind === "snooze" ? (
          <Held when={!keys.length}>
            <SnoozeEditor presets={prefs.snoozePresets} format={prefs.timeFormat} save={set} />
          </Held>
        ) : field.kind === "shells" ? (
          <Held when={!keys.length}>
            <ShellEditor found={controller.foundShells} prefs={prefs} update={update} />
          </Held>
        ) : field.kind === "nesting" ? (
          <Held when={!keys.length}>
            <NestingPatterns title={title} patterns={prefs[field.id]} save={set} />
          </Held>
        ) : field.kind === "prose" ? (
          <Held when={!keys.length}>
            <ProseInput
              label={title}
              value={mixed ? "" : prefs[field.id]}
              placeholder={
                mixed
                  ? t("Mixed. Enter instructions to apply to all selected targets.")
                  : t(field.placeholder)
              }
              save={set}
            />
          </Held>
        ) : undefined
      }
    >
      <Held
        when={
          !!unavailable ||
          (isDecided(policy, id) &&
            (shownKeys.length === 1 || id === "browserSearch" || id === "commitStyle"))
        }
      >
        {control()}
      </Held>
    </Row>
  );
}
