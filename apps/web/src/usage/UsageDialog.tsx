import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { RefreshCw, X } from "@w-code/icons";
import type {
  LoggedUsage,
  LogProgress,
  ModelPrice,
  Project,
  ProviderLimits,
  SourceLimits,
  Thread,
  UsageAgent,
  UsageRecord,
} from "@w-code/contracts";
import { isProvider } from "@w-code/agents/providers";
import type { Preferences } from "@w-code/preferences";
import { ownPriceOf } from "@w-code/preferences/prices";
import { call } from "../app/api";
import { ProjectIcon } from "../projects/ProjectIcon";
import { usePreferences } from "../settings/context";
import { Select } from "../ui/Select";
import { periodLabel } from "./Chart";
import { Limits, Mark } from "./LimitsTab";
import { ModelFilter } from "./ModelFilter";
import { PriceDialog } from "./PriceDialog";
import { Segments } from "../ui/Segments";
import { TokensTab } from "./TokensTab";
import {
  mapped,
  entries,
  plural,
  projectLabel,
  providerNames,
  providers,
  ranges,
  summarize,
  type Metric,
  type Range,
} from "./model";
import "../settings/settings.css";
import "./usage.css";

const tabs = [
  ["cost", "Cost"],
  ["tokens", "Tokens"],
  ["limits", "Limits"],
] as const satisfies readonly (readonly [Metric | "limits", string])[];
type Saved = { metric: (typeof tabs)[number][0]; range: Range };
const STORAGE = "wcb:usage-page";

function saved(): Saved {
  try {
    const value: Partial<Saved> = JSON.parse(localStorage.getItem(STORAGE) ?? "{}");
    return {
      metric: tabs.find(([metric]) => metric === value.metric)?.[0] ?? "limits",
      range: ranges.find(([range]) => range === value.range)?.[0] ?? "30",
    };
  } catch {
    return { metric: "limits", range: "30" };
  }
}

/** Segments, or a list in a header too narrow for them. */
const Choice = <Value extends string>(props: {
  label: string;
  value: Value;
  options: readonly (readonly [Value, string])[];
  onChange: (value: Value) => void;
}) => (
  <>
    <Segments {...props} />
    <Select {...props} className="us-narrow" />
  </>
);

/** Built like the Settings dialog: over the workbench, closed by Escape, its button or the backdrop. */
export function UsageDialog({
  threads,
  projects,
  running,
  select,
  close,
  report,
  limits,
  readLimits,
  save: savePreferences,
}: {
  /** The threads of the projects that are not archived. */
  threads: Thread[];
  /** Archived projects included. */
  projects: Project[];
  /** How many threads are working. Usage is read again when one starts or finishes. */
  running: number;
  select: (id: string) => void;
  close: () => void;
  report: (error: unknown) => void;
  /** What the host last read, shared with the ring. */
  limits?: { list: ProviderLimits[]; now: number };
  readLimits: (fresh?: boolean) => Promise<void>;
  save: (patch: Partial<Pick<Preferences, "modelPrices" | "usageHiddenModels">>) => void;
}) {
  const { timeFormat, modelPrices, usageHiddenModels } = usePreferences();
  const [{ metric, range }, setSaved] = useState(saved);
  const [project, setProject] = useState("");
  const [provider, setProvider] = useState<UsageAgent | "">("");
  const [usage, setUsage] = useState<{
    records: UsageRecord[];
    logged: LoggedUsage;
    archived: Thread[];
    now: number;
  }>();
  const [logs, setLogs] = useState<LogProgress & { done: boolean }>();
  const open = useRef(true);
  const [prices, setPrices] = useState<{ table: Record<string, ModelPrice>; failed?: boolean }>();
  const [pricing, setPricing] = useState<{ model?: string }>();
  const [sources, setSources] = useState<SourceLimits[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const backdrop = useRef(false);
  function shut() {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    dialog.current?.close();
    close();
  }
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    el.focus();
    open.current = true;
    return () => {
      open.current = false;
      el.close();
    };
  }, []);
  function save(patch: Partial<Saved>) {
    const next = { metric, range, ...patch };
    setSaved(next);
    try {
      localStorage.setItem(STORAGE, JSON.stringify(next));
    } catch {}
  }
  const loadUsage = () =>
    Promise.all([call("usage"), call("loggedUsage"), call("archivedThreads")]).then(
      ([records, logged, archived]) => setUsage({ records, logged, archived, now: Date.now() }),
    );
  /** Shows what is known, then again once the session logs are read up to their ends. */
  async function readUsage() {
    try {
      await loadUsage();
      while (open.current) {
        const progress = await call("readSessionLogs");
        setLogs(progress);
        if (!progress.done) continue;
        if (progress.total) await loadUsage();
        return;
      }
    } catch (error) {
      report(error);
    }
  }
  useEffect(() => {
    void readUsage();
  }, [running, projects]);
  const everyLimit = (fresh = false) =>
    Promise.all([readLimits(fresh), call("sourceLimits", fresh).then(setSources)]).catch(report);
  useEffect(() => {
    void everyLimit();
  }, []);
  function refresh() {
    setRefreshing(true);
    void (metric === "limits" ? everyLimit(true) : readUsage()).finally(() => setRefreshing(false));
  }
  const listed = projects.some((item) => item.id === project) ? project : "";
  // A project restored since the last read has its threads in both lists.
  const archived = new Set(projects.filter((item) => item.archived).map((item) => item.id));
  const everyThread = [
    ...threads,
    ...(usage?.archived.filter((thread) => archived.has(thread.project)) ?? []),
  ];
  const everything = usage && entries(usage.records, everyThread, usage.logged);
  const recorded = [...new Set(everything?.map((entry) => entry.model))].sort();
  const all = everything && mapped(everything, { hidden: usageHiddenModels, prices: modelPrices });
  // An agent that is no provider of the app is only listed once it was used.
  const agents = new Set(everything?.map((entry) => entry.provider));
  const listedAgents = providers.filter(
    (item) => isProvider(item) || agents.has(item) || item === provider,
  );
  const used = [...new Set(all?.map((entry) => entry.model))].sort();
  const models = all && JSON.stringify(used);
  useEffect(() => {
    if (models === undefined) return;
    let current = true;
    call("modelPrices", JSON.parse(models)).then(
      (table) => current && setPrices({ table }),
      () => current && setPrices((held) => ({ table: held?.table ?? {}, failed: !held?.table })),
    );
    return () => {
      current = false;
    };
  }, [models]);
  const own = Object.fromEntries(
    used.flatMap((model) => {
      const price = ownPriceOf(modelPrices, model);
      return price ? [[model, price]] : [];
    }),
  );
  const summary =
    all &&
    metric !== "limits" &&
    (prices || metric === "tokens") &&
    summarize(all, {
      range,
      now: usage.now,
      threads: everyThread,
      projects,
      project: listed || undefined,
      provider: provider || undefined,
      metric,
      prices: { ...prices?.table, ...own },
    });
  const first = summary && summary.buckets[0];
  const last = summary && summary.buckets.at(-1);
  return (
    <dialog
      ref={dialog}
      className="usage-dialog"
      aria-label="Usage"
      onCancel={(e) => {
        e.preventDefault();
        shut();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          if (e.nativeEvent.isComposing || e.repeat) e.preventDefault();
        } else if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "u") {
          // The shortcut that opened it. The app's own key handler rests under a modal.
          e.preventDefault();
          shut();
        }
      }}
      onPointerDown={(e) => {
        backdrop.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (backdrop.current && e.target === e.currentTarget) shut();
        backdrop.current = false;
      }}
    >
      <div className="usage-page">
        <header className="us-header row">
          <h2>Usage</h2>
          {metric !== "limits" && (
            <>
              <span className="us-slash" aria-hidden="true">
                /
              </span>
              <Select
                label="Project"
                value={listed}
                options={[
                  ["", "All projects"],
                  ...projects.map(
                    (item) =>
                      [
                        item.id,
                        projectLabel(item),
                        <ProjectIcon key={item.id} project={item} />,
                      ] as const,
                  ),
                ]}
                onChange={setProject}
              />
            </>
          )}
          <span className="us-slash" aria-hidden="true">
            /
          </span>
          <Select
            label="Provider"
            value={provider}
            options={[
              ["", "All providers"],
              ...listedAgents.map(
                (item) => [item, providerNames[item], <Mark key={item} provider={item} />] as const,
              ),
            ]}
            onChange={setProvider}
          />
          {metric !== "limits" && recorded.length > 1 && (
            <>
              <span className="us-slash" aria-hidden="true">
                /
              </span>
              <ModelFilter
                models={recorded}
                hidden={usageHiddenModels}
                change={(usageHiddenModels) => savePreferences({ usageHiddenModels })}
              />
            </>
          )}
          {summary && first && last && (
            <span className="us-window-label clip">
              {periodLabel(first.start, summary.resolution, timeFormat)} to{" "}
              {periodLabel(last.start, summary.resolution, timeFormat)}
            </span>
          )}
          <span className="fill" />
          {metric !== "limits" && (
            <Choice
              label="Usage period"
              value={range}
              options={ranges}
              onChange={(range) => save({ range })}
            />
          )}
          <Choice
            label="Usage metric"
            value={metric}
            options={tabs}
            onChange={(metric) => save({ metric })}
          />
          <button
            data-tip
            aria-label={metric === "limits" ? "Refresh limits" : "Refresh usage"}
            aria-busy={refreshing}
            disabled={refreshing}
            onClick={refresh}
          >
            <RefreshCw />
          </button>
          <button data-tip aria-label="Close" aria-keyshortcuts="Escape" onClick={shut}>
            <X />
          </button>
        </header>
        <div className="scroll fill">
          <div className="us-content">
            {metric === "limits" ? (
              <Limits
                limits={limits?.list}
                now={limits?.now ?? 0}
                provider={provider || undefined}
                {...{ sources, timeFormat, readLimits }}
              />
            ) : summary ? (
              <>
                {logs && !logs.done && (
                  <p className="us-note" role="status">
                    Reading the logs of sessions outside W Code
                    {logs.total > 0 && ", " + Math.floor((logs.read / logs.total) * 100) + "%"}…
                  </p>
                )}
                {logs?.done && logs.failed > 0 && (
                  <p className="us-note">
                    {plural(logs.failed, "session log")} could not be read. Usage in{" "}
                    {logs.failed === 1 ? "it" : "them"} may be missing here.
                  </p>
                )}
                {prices?.failed && (
                  <p className="us-note">List prices could not be loaded, so costs are missing.</p>
                )}
                <TokensTab
                  {...{ summary, metric, range, timeFormat, select }}
                  own={own}
                  setPrice={(model) => setPricing({ model })}
                />
              </>
            ) : (
              <p className="us-note">Reading usage…</p>
            )}
          </div>
        </div>
      </div>
      {pricing && (
        <PriceDialog
          prices={modelPrices}
          model={pricing.model}
          models={[...new Set([...recorded, ...used])].filter(Boolean).sort()}
          save={(modelPrices) => savePreferences({ modelPrices })}
          close={() => setPricing(undefined)}
        />
      )}
    </dialog>
  );
}
