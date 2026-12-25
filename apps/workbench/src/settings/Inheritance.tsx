// Follows T3 Code's SettingInheritance: a marker after a row's title that shows where its value
// comes from.
import { useState } from "react";
import { flushSync } from "react-dom";
import { Check, Layers as LayersIcon, Monitor } from "@w-code/icons";
import { counted, t } from "../i18n";
import { Popover } from "../ui/popover";

/** The places a value can be set in, the one that goes first at the top. */
export type Layers = {
  /** Absent where no project is picked. */
  project?: { value?: string };
  environment?: string;
  /** Absent for what a `w.json` cannot set. */
  file?: { value?: string };
  builtIn: string;
};
export type Source = {
  id: string;
  /** Tells the checkouts of a project apart. */
  place?: string;
  layers: Layers;
};
type Override = { id: string; name: string; value: string };
type Props = {
  title: string;
  sources: Source[];
  mixed?: boolean;
  /** Gives every checkout the value one of them has. */
  applyToAll?: (id: string) => void;
  /** The projects that have a value of their own. */
  overrides?: Override[];
  open?: (id: string) => void;
  clear?: (ids: string[]) => void;
};

function chainOf({ project, environment, file, builtIn }: Layers) {
  const chain = [
    ...(project ? [{ id: "project", label: t("Project"), value: project.value }] : []),
    { id: "environment", label: t("Environment"), value: environment },
    ...(file ? [{ id: "file", label: "w.json", value: file.value }] : []),
    { id: "default", label: t("Default"), value: builtIn as string | undefined },
  ];
  return { chain, winner: chain.find(({ value }) => value !== undefined)!.id };
}

function summaryOf(layers: Layers) {
  const { winner } = chainOf(layers);
  if (winner === "project") return t("Overridden for this project");
  if (winner === "file") return t("Inherited from the repository’s w.json");
  if (layers.project) return t("Inherited from {machine}", { machine: t("Local") });
  return winner === "environment" ? t("Set on the environment") : t("Built-in default");
}

export function Inheritance({ title, sources, mixed, applyToAll, overrides = [], open, clear }: Props) {
  const [anchor, show] = useState<HTMLElement | null>(null);
  const [first] = sources;
  if (!first) return null;
  // The button that was pressed can be gone after it, and the focus with it.
  function run(change: () => void) {
    flushSync(() => show(null));
    change();
  }
  const summary = [
    mixed ? t("Mixed across selected checkouts") : summaryOf(first.layers),
    ...(overrides.length
      ? [counted(overrides.length, "{count} project override", "{count} project overrides")]
      : []),
  ].join(" · ");
  const state = mixed
    ? "mixed"
    : chainOf(first.layers).winner === "project"
      ? "overridden"
      : // A value set right here explains nothing new, so its marker waits for the pointer.
        first.layers.project || overrides.length
        ? "inherited"
        : "quiet";
  return (
    <>
      <button
        type="button"
        className="pref-source"
        data-state={state}
        data-tip={summary}
        aria-label={t("{summary}. Show where this value comes from", { summary })}
        aria-haspopup="dialog"
        aria-expanded={!!anchor}
        onClick={(e) => show(anchor ? null : e.currentTarget)}
      >
        <LayersIcon />
      </button>
      {anchor && (
        <Popover
          anchor={anchor}
          align="start"
          label={t("Where {title} comes from", { title })}
          className="pref-sources"
          initialFocus="surface"
          onClose={() => show(null)}
        >
          {sources.map(({ id, place, layers }) => {
            const { chain, winner } = chainOf(layers);
            return (
              <section key={id}>
                <h4>
                  <Monitor />
                  <span className="clip">{[t("Local"), place].filter(Boolean).join(" · ")}</span>
                </h4>
                <ol>
                  {chain.map((layer) => (
                    <li
                      key={layer.id}
                      aria-current={layer.id === winner || undefined}
                      data-set={layer.value !== undefined}
                    >
                      <span className="clip">{layer.label}</span>
                      <span className="clip">{layer.value ?? t("Inherits")}</span>
                      {layer.id === winner ? <Check /> : <i />}
                    </li>
                  ))}
                </ol>
                {mixed && applyToAll && winner === "project" && (
                  <button className="pref-action" onClick={() => run(() => applyToAll(id))}>
                    {t("Apply to all")}
                  </button>
                )}
              </section>
            );
          })}
          {overrides.length > 0 && (
            <section>
              <h4>
                <span className="fill">{t("Overridden by")}</span>
                <button onClick={() => run(() => clear?.(overrides.map(({ id }) => id)))}>
                  {overrides.length === 1 ? t("Reset it") : t("Reset all")}
                </button>
              </h4>
              <ul>
                {overrides.map(({ id, name, value }) => (
                  <li key={id}>
                    <button className="clip" onClick={() => run(() => open?.(id))}>
                      {name}
                    </button>
                    <span className="clip">{value}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </Popover>
      )}
    </>
  );
}
