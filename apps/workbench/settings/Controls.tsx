import { useState, type ReactNode } from "react";
import { ChevronDown, Undo2 } from "lucide-react";
import {
  type Preferences,
  type PreferencePatch,
  type Scope,
  modelPattern,
  defaults,
  resolvePreferences,
} from "../../../packages/preferences";
import type { Field } from "./catalog";
import type { SettingsController } from "./preferences";
import { enableAlerts } from "./notifications";

export function Group({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section>
      <div className="pref-heading">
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
  children,
}: {
  id: string;
  title: string;
  description?: ReactNode;
  reset?: () => void;
  children?: ReactNode;
}) {
  return (
    <div id={"pref-" + id} tabIndex={-1} className="pref-row">
      <div>
        <h3>
          {title}
          {reset && (
            <button title="Reset to default" aria-label={"Reset " + title} onClick={reset}>
              <Undo2 />
            </button>
          )}
        </h3>
        {description && <p>{description}</p>}
      </div>
      {children && <div className="pref-control">{children}</div>}
    </div>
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
      <select aria-label={title} value={value} onChange={(e) => select(e.target.value)}>
        {Object.entries(options).map(([v, label]) => (
          <option key={v} value={v}>
            {label}
          </option>
        ))}
      </select>
      <ChevronDown />
    </div>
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
export function FieldControl({ field, controller, scope }: ControlProps & { field: Field }) {
  const { id, title, description, options } = field;
  const [warning, warn] = useState("");
  const { stored, write } = controller;
  const value = resolvePreferences(stored, scope)[id];
  const changed =
    scope === "project"
      ? Object.hasOwn(stored.project, id)
      : Array.isArray(value)
        ? value.length > 0
        : value !== defaults[id];
  const update = (v: Preferences[keyof Preferences] | null) =>
    write(scope, { [id]: v } as PreferencePatch);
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
    update(value);
  }
  return (
    <Row
      {...{ id, title }}
      description={warning || description}
      reset={
        changed
          ? () => {
              warn("");
              update(scope === "project" ? null : defaults[id]);
            }
          : undefined
      }
    >
      {Array.isArray(value) ? (
        <Entries hidden={value} update={update} />
      ) : typeof value === "boolean" ? (
        <button role="switch" aria-label={title} aria-checked={value} onClick={() => update(!value)}>
          <span />
        </button>
      ) : typeof value === "number" ? (
        <>
          <output>{value}px</output>
          <input
            type="range"
            min={11}
            max={24}
            aria-label={title}
            value={value}
            onChange={(e) => update(+e.target.value)}
          />
        </>
      ) : options && typeof value === "string" ? (
        <Choice title={title} options={options} value={value} select={select} />
      ) : null}
    </Row>
  );
}
export function ModelInput({
  title,
  value,
  save,
  models,
}: {
  title: string;
  value: string;
  save: (value: string) => void;
  models: string[];
}) {
  const [draft, setDraft] = useState(value);
  const [invalid, setInvalid] = useState(false);
  return (
    <div className="pref-model">
      <input
        list={"models-" + title}
        aria-label={title + " default model"}
        value={draft}
        placeholder="CLI default"
        maxLength={200}
        aria-invalid={invalid}
        onChange={(e) => {
          setDraft(e.target.value);
          setInvalid(false);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "Escape" && (draft !== value || invalid)) {
            e.stopPropagation();
            e.preventDefault();
            setDraft(value);
            setInvalid(false);
          }
        }}
        onBlur={() => {
          const next = draft.trim();
          if (next && !modelPattern.test(next)) {
            setInvalid(true);
            return;
          }
          setDraft(next);
          if (next !== value) save(next);
        }}
      />
      <datalist id={"models-" + title}>
        {models.map((m) => (
          <option key={m} value={m} />
        ))}
      </datalist>
      {invalid && <small role="alert">Enter a valid model ID without spaces.</small>}
    </div>
  );
}
