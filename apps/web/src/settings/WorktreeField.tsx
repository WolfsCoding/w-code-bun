import { useState } from "react";
import type { Project } from "@w-code/contracts";
import { Minus, Plus } from "@w-code/icons";
import { isDecided } from "@w-code/policy";
import {
  baseline,
  ranges,
  resolvePreferences,
  worktreeRules,
  type PreferencePatch,
} from "@w-code/preferences";
import { t } from "../i18n";
import { Held, ManagedBy } from "../policy/Managed";
import { pastedPath } from "../projects/paths";
import { Switch } from "../ui/Switch";
import type { Field } from "./catalog";
import { Choice, ProseInput, Row, TextInput, textProblem, type ControlProps } from "./Controls";
import { Inheritance } from "./Inheritance";
import "./worktreeSettings.css";

// An age can cause deletion. Keep a new or edited age local until Enter or focus leaves
// the whole control, so stepping through lower ages and switching off never submit them.
export function Retention({
  label,
  value,
  off,
  max,
  save,
}: {
  label: string;
  value: number;
  off: number;
  max: number;
  save: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string>();
  const on = value !== off || draft !== undefined;
  const text = draft ?? String(value);
  const min = off + 1;
  const days = Number(text);
  const valid = text.trim() !== "" && Number.isFinite(days);
  const clamp = (n: number) => Math.min(max, Math.max(min, Math.round(n)));
  function step(delta: number) {
    setDraft(String(clamp((valid ? days : value === off ? 8 : value) + delta)));
  }
  return (
    <div
      className="pref-retention"
      onBlur={(event) => {
        if (
          event.currentTarget.contains(event.relatedTarget) ||
          event.target === event.target.ownerDocument.activeElement ||
          draft === undefined
        )
          return;
        setDraft(undefined);
        if (valid && clamp(days) !== value) save(clamp(days));
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Escape" && draft !== undefined) {
          event.preventDefault();
          event.stopPropagation();
          setDraft(undefined);
        }
      }}
      onMouseDown={(event) => {
        if ((event.target as Element).closest("button")) {
          event.preventDefault();
          event.currentTarget.querySelector("input")?.focus();
        }
      }}
    >
      {on ? (
        <div className="pref-retention-days">
          <button
            type="button"
            aria-label={t("Decrease {label}", { label })}
            disabled={valid && days <= min}
            onClick={() => step(-1)}
          >
            <Minus />
          </button>
          <input
            type="text"
            inputMode="numeric"
            role="spinbutton"
            autoFocus={value === off}
            aria-valuemin={min}
            aria-valuemax={max}
            aria-valuenow={valid ? days : undefined}
            aria-label={t("{label} in days", { label })}
            value={text}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "Enter") event.currentTarget.blur();
              if (event.key === "ArrowUp" || event.key === "ArrowDown") {
                event.preventDefault();
                step(event.key === "ArrowUp" ? 1 : -1);
              }
            }}
          />
          <span aria-hidden>{t(days === 1 ? "day" : "days")}</span>
          <button
            type="button"
            aria-label={t("Increase {label}", { label })}
            disabled={valid && days >= max}
            onClick={() => step(1)}
          >
            <Plus />
          </button>
        </div>
      ) : (
        <span>{t("Off")}</span>
      )}
      <Switch
        label={label}
        checked={on}
        onChange={(next) => {
          setDraft(next ? "8" : undefined);
          if (!next && value !== off) save(off);
        }}
      />
    </div>
  );
}

export function WorktreeField({
  field,
  controller,
  scope,
  projects,
  choose,
}: ControlProps & {
  field: Field;
  projects: Project[];
  choose: (id: string) => void;
}) {
  const { id } = field;
  const title = t(field.title);
  const project = scope === "project";
  const { stored } = controller;
  const { policy } = stored;
  const prefs = resolvePreferences(stored, scope);
  const base = baseline(policy);
  const members = project ? controller.members.map(controller.storedOf) : [];
  const mixed = members.some((member) => resolvePreferences(member)[id] !== prefs[id]);
  const rule = worktreeRules.some((key) => key === id);
  const locked = isDecided(policy, id) || (rule && isDecided(policy, "worktreeCleanup"));
  const changed = project
    ? members.some((member) => Object.hasOwn(member.project, id))
    : id === "worktreeSubmodules"
      ? Object.hasOwn(stored.device, id)
      : prefs[id] !== base[id];
  const save = (value: string | number | boolean | null) =>
    controller.write(scope, {
      [id]: id === "worktreeCleanup" && value === "inherit" ? null : value,
    } as PreferencePatch);
  const show = (value: unknown) => {
    if (value === undefined) return;
    if (field.kind === "choice") return t(field.options[String(value)]);
    if (typeof value === "boolean") return t(value ? "On" : "Off");
    return String(value) || t("None");
  };
  const sources = (project ? controller.members : ["device"]).map((key) => {
    const member = project ? controller.storedOf(key) : stored;
    return {
      id: key,
      place: members.length > 1 ? projects.find((item) => item.id === key)?.root : undefined,
      layers: {
        project: project ? { value: show(member.project[id]) } : undefined,
        environment: show(member.device[id]),
        file: id === "worktreeSubmodules" ? { value: show(member.shared?.[id]) } : undefined,
        builtIn: show(base[id])!,
      },
    };
  });
  const overrides =
    project || rule
      ? []
      : projects.flatMap(({ id: key, name }) => {
          const value = show(controller.storedOf(key).project[id]);
          return value === undefined ? [] : [{ id: key, name, value }];
        });
  let description = field.description;
  if (project && id === "worktreeSubmodules")
    description = "How new worktrees in this project populate git submodules.";
  if (id === "worktreeCleanup" && prefs.worktreeCleanup === "off")
    description = "Keep this project's worktrees until you delete them manually.";
  if (id === "worktreeCleanup" && prefs.worktreeCleanup === "custom")
    description = "Use these rules for this project.";
  if (id === "worktreeKeepWhen") {
    if (prefs.worktreeKeepWhen === "any-local-files")
      description =
        "Includes ignored files, except node_modules. Kept worktrees lose only node_modules.";
    if (prefs.worktreeKeepWhen === "tracked-changes")
      description =
        "Deletes untracked and ignored files, including .env. Kept worktrees lose only installed packages and build caches.";
  }
  function control() {
    switch (field.kind) {
      case "switch":
        return (
          <Switch
            label={id === "worktreeFromRemote" ? t("Start new worktrees from remote by default") : title}
            checked={!mixed && prefs[field.id]}
            onChange={save}
          />
        );
      case "number": {
        const [off, max] = ranges[field.id];
        const value = prefs[field.id];
        return <Retention key={String(value) + mixed} label={title} {...{ value, off, max, save }} />;
      }
      case "choice":
        return (
          <Choice
            title={id === "worktreeSubmodules" ? t("Worktree submodules") : title}
            value={mixed ? "" : prefs[field.id]}
            shown={mixed ? t("Mixed") : undefined}
            options={Object.fromEntries(
              Object.entries(field.options).map(([key, label]) => [key, t(label)]),
            )}
            select={save}
          />
        );
      case "text":
        return (
          <TextInput
            label={title}
            value={mixed ? "" : prefs[field.id]}
            placeholder={mixed ? t("Mixed") : t(field.placeholder)}
            save={save}
            normalize={id === "worktreeFolder" ? pastedPath : undefined}
            check={(text) => textProblem(field.id, text)}
            maxLength={id === "branchPrefix" ? 100 : 1000}
          />
        );
    }
  }
  return (
    <Row
      {...{ id, title }}
      mark={
        !rule &&
        !locked && (
          <Inheritance
            {...{ title, sources, mixed, overrides }}
            open={choose}
            clear={(ids) => controller.write("project", { [id]: null }, ids)}
            applyToAll={(key) => {
              const from = resolvePreferences(controller.storedOf(key));
              if (id === "worktreeCleanup" && from.worktreeCleanup === "custom") {
                controller.write("project", {
                  worktreeCleanup: "custom",
                  ...Object.fromEntries(worktreeRules.map((rule) => [rule, from[rule]])),
                });
              } else controller.write("project", { [id]: from[id] });
            }}
          />
        )
      }
      reset={
        !locked && changed && !rule && id !== "worktreeCleanup"
          ? () => save(project || id === "worktreeSubmodules" ? null : (base[id] as string | boolean))
          : undefined
      }
      resetTip={project ? t("Reset to inherited value") : undefined}
      description={
        <>
          {t(description)}
          {id === "branchNaming" && !mixed && prefs.branchNaming === "semantic" && (
            <span className="pref-worktree-status">
              {t(
                "The model chooses a prefix that describes the work, such as feat/add-search, fix/login-timeout, or refactor/auth.",
              )}
            </span>
          )}
          {mixed && <span className="pref-worktree-status">{t("Mixed across selected checkouts")}</span>}
          {policy && locked && <ManagedBy policy={policy} />}
        </>
      }
      below={
        field.kind === "prose" && (
          <Held when={locked}>
            <ProseInput
              label={title}
              value={mixed ? "" : prefs[field.id]}
              save={save}
              placeholder={
                mixed
                  ? t("Mixed. Enter instructions to apply to all selected targets.")
                  : t(field.placeholder)
              }
            />
          </Held>
        )
      }
    >
      {field.kind !== "prose" && <Held when={locked}>{control()}</Held>}
    </Row>
  );
}
