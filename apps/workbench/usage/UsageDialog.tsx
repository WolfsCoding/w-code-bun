import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { RefreshCw, X } from "lucide-react";
import type { Project, Provider, ProviderLimits, Thread, UsageRecord } from "../../../packages/protocol";
import { call } from "../api";
import { ProjectIcon } from "../projects/ProjectIcon";
import { usePreferences } from "../settings/context";
import { clock, type TimeFormat } from "../time";
import { Select } from "../ui/Select";
import { periodLabel, UsageChart } from "./Chart";
import {
  allowance,
  entries,
  formatPercent,
  formatTokens,
  plural,
  projectLabel,
  providerNames,
  providers,
  ranges,
  summarize,
  tokenTypes,
  type Range,
  type Summary,
} from "./model";
import "../settings/settings.css";
import "./usage.css";

type Metric = "tokens" | "limits";
type Breakdown = "model" | "time" | "thread";
const textNames = { title: "Thread titles", commit: "Commit messages" };
type Saved = { metric: Metric; range: Range };
const STORAGE = "wcb:usage-page";

function saved(): Saved {
  try {
    const value: Partial<Saved> = JSON.parse(localStorage.getItem(STORAGE) ?? "{}");
    return {
      metric: value.metric === "limits" ? "limits" : "tokens",
      range: ranges.find(([range]) => range === value.range)?.[0] ?? "30",
    };
  } catch {
    return { metric: "tokens", range: "30" };
  }
}

function Segments<Value extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: Value;
  options: readonly (readonly [Value, string])[];
  onChange: (value: Value) => void;
}) {
  return (
    <div className="us-segments row" role="group" aria-label={label}>
      {options.map(([key, text]) => (
        <button key={key} aria-pressed={key === value} onClick={() => onChange(key)}>
          {text}
        </button>
      ))}
    </div>
  );
}

const Mark = ({ provider }: { provider: Provider }) => (
  <img className="provider" alt="" draggable={false} src={"/" + provider + ".svg"} />
);

function ShareBar({ label, segments }: { label: string; segments: ReturnType<typeof tokenTypes> }) {
  const shown = segments.map((segment, kind) => ({ ...segment, kind })).filter((s) => s.value > 0);
  const total = shown.reduce((sum, segment) => sum + segment.value, 0);
  if (!total) return null;
  return (
    <section className="us-share">
      <h3>{label}</h3>
      <div className="us-share-bar row" aria-hidden="true">
        {shown.map(({ label, value, kind }) => (
          <span
            key={label}
            data-kind={kind}
            data-tip={label + " · " + formatTokens(value) + " · " + formatPercent(value / total)}
            style={{ flex: (value / total) * 100 + " 1 0" }}
          />
        ))}
      </div>
      <ul aria-label={label}>
        {shown.map(({ label, value, kind }) => (
          <li key={label} className="row">
            <span data-kind={kind} />
            <span>{label}</span>
            <b data-tip={value.toLocaleString() + " tokens"}>{formatTokens(value)}</b>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Limits({
  limits,
  now,
  timeFormat,
}: {
  limits?: ProviderLimits[];
  now: number;
  timeFormat?: TimeFormat;
}) {
  if (!limits) return <p className="us-note">Asking the installed CLIs…</p>;
  if (!limits.length) return <p className="us-note">No installed CLI reported its limits.</p>;
  return (
    <div className="us-limits">
      {limits.map((item) => (
        <section key={item.provider} aria-label={providerNames[item.provider] + " limits"}>
          <h3 className="row">
            <Mark provider={item.provider} />
            {providerNames[item.provider]}
            <span className="us-checked">Checked {clock(item.checkedAt, timeFormat)}</span>
          </h3>
          {"error" in item ? (
            <p className="us-note">{item.error}</p>
          ) : (
            item.windows.map((window) => {
              const { left, resets, timeLeft } = allowance(window, now);
              return (
                <div key={window.label} className="us-window">
                  <span className="row">
                    {window.label}
                    <b>{left}% left</b>
                  </span>
                  <span
                    className="us-meter"
                    role="img"
                    aria-label={window.label + ": " + left + "% left" + (resets ? ", " + resets : "")}
                    data-tip={
                      timeLeft === undefined
                        ? left + "% left"
                        : left +
                          "% left · " +
                          timeLeft +
                          "% of the window left\nThe line is where even spending would be."
                    }
                    data-provider={item.provider}
                  >
                    <span className="us-fill" style={{ width: left + "%" }} />
                    {timeLeft !== undefined && (
                      <span className="us-pace" style={{ left: timeLeft + "%" }} />
                    )}
                  </span>
                  <span className="us-resets">{resets}</span>
                </div>
              );
            })
          )}
        </section>
      ))}
    </div>
  );
}

function Tokens({
  summary,
  range,
  timeFormat,
  select,
}: {
  summary: Summary;
  range: Range;
  timeFormat?: TimeFormat;
  select: (id: string) => void;
}) {
  const [breakdown, setBreakdown] = useState<Breakdown>("model");
  const { totals, resolution } = summary;
  const shown = summary.providers.map((item) => item.provider);
  const share = (value: number) => (totals.total ? value / totals.total : 0);
  const peak = summary.models[0]?.total ?? 0;
  const period = resolution === "hour" ? "Hour" : "Day";
  const periods = summary.buckets.filter((bucket) => bucket.total > 0).toReversed();
  const types = tokenTypes(totals);
  const metrics: [string, number][] = [
    ["Processed tokens", totals.total],
    ["Cached input", totals.cachedInput],
    ["Uncached input", types[0].value],
    ["Output", totals.output],
  ];
  const none = (columns: number) => (
    <tr>
      <td colSpan={columns} className="us-none">
        No activity in this window.
      </td>
    </tr>
  );
  return (
    <>
      <section className="us-overview">
        <div className="us-summary">
          <p className="us-total" data-tip={totals.total.toLocaleString() + " tokens"}>
            {formatTokens(totals.total)}
          </p>
          <p className="us-sub">
            {plural(totals.turns, "turn")} ·{" "}
            {plural(
              summary.projects.reduce((sum, project) => sum + project.threads.length, 0),
              "thread",
            )}
            {totals.texts > 0 && " · " + plural(totals.texts, "generated text")}
          </p>
          <dl className="us-providers">
            {summary.providers.map((item) => (
              <div key={item.provider}>
                <dt className="row">
                  <span className="us-dot" data-provider={item.provider} />
                  <Mark provider={item.provider} />
                  {providerNames[item.provider]}
                  <span>{plural(item.turns, "turn")}</span>
                </dt>
                <dd>
                  <span>{formatPercent(share(item.total))} of tokens</span>
                  <b data-tip={item.total.toLocaleString() + " tokens"}>{formatTokens(item.total)}</b>
                </dd>
              </div>
            ))}
          </dl>
        </div>
        <div className="us-figure">
          <h3>{resolution === "hour" ? "Hourly" : "Daily"} processed tokens</h3>
          <UsageChart {...{ summary, shown, timeFormat }} />
        </div>
      </section>
      {summary.undated > 0 && (
        <p className="us-note">
          {range === "all"
            ? "Includes " +
              formatTokens(summary.undated) +
              " tokens from older turns that have no date. They are not in the chart."
            : formatTokens(summary.undated) +
              " tokens from older turns have no date. They count in All time only."}
        </p>
      )}
      {summary.uncached && (
        <p className="us-note">
          Claude Code turns from older builds are counted without their cached input, which those builds
          did not save.
        </p>
      )}
      <section>
        <h3>Totals</h3>
        <dl className="us-metrics">
          {metrics.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd data-tip={value.toLocaleString() + " tokens"}>{formatTokens(value)}</dd>
            </div>
          ))}
        </dl>
      </section>
      <ShareBar label="Tokens by type" segments={types} />
      <section>
        <div className="us-heading row">
          <h3 className="fill">Breakdown</h3>
          <Segments
            label="Usage breakdown"
            value={breakdown}
            options={[
              ["model", "Model"],
              ["time", period],
              ["thread", "Thread"],
            ]}
            onChange={setBreakdown}
          />
        </div>
        {breakdown === "model" && (
          <table className="us-table">
            <thead>
              <tr>
                <th>#</th>
                <th className="us-wide">Model</th>
                <th>Turns</th>
                <th>Share</th>
                <th>Tokens</th>
              </tr>
            </thead>
            <tbody>
              {summary.models.length
                ? summary.models.map((model, index) => (
                    <tr key={model.provider + model.model}>
                      <td>{index + 1}</td>
                      <td className="us-wide">
                        <span className="row us-name">
                          <Mark provider={model.provider} />
                          {model.model ? (
                            model.model
                          ) : (
                            <span data-tip="The thread left the model to the CLI, and the CLI did not name it.">
                              {providerNames[model.provider]} default
                            </span>
                          )}
                        </span>
                        <span
                          className="us-bar"
                          data-provider={model.provider}
                          style={{ width: Math.max(8, (model.total / peak) * 190) }}
                        />
                      </td>
                      <td>
                        {model.turns || !model.texts
                          ? model.turns.toLocaleString()
                          : plural(model.texts, "text")}
                      </td>
                      <td>{formatPercent(share(model.total))}</td>
                      <td data-tip={model.total.toLocaleString() + " tokens"}>
                        {formatTokens(model.total)}
                      </td>
                    </tr>
                  ))
                : none(5)}
            </tbody>
          </table>
        )}
        {breakdown === "time" && (
          <table className="us-table">
            <thead>
              <tr>
                <th className="us-wide">{period}</th>
                {shown.map((provider) => (
                  <th key={provider}>{providerNames[provider]}</th>
                ))}
                <th>Total</th>
              </tr>
            </thead>
            <tbody>
              {periods.length
                ? periods.map((bucket) => (
                    <tr key={bucket.start}>
                      <td>{periodLabel(bucket.start, resolution, timeFormat)}</td>
                      {shown.map((provider) => (
                        <td key={provider}>{formatTokens(bucket.byProvider[provider])}</td>
                      ))}
                      <td>
                        <b>{formatTokens(bucket.total)}</b>
                      </td>
                    </tr>
                  ))
                : none(shown.length + 2)}
            </tbody>
          </table>
        )}
        {breakdown === "thread" && (
          <table className="us-table">
            <thead>
              <tr>
                <th className="us-wide">Thread</th>
                <th>Turns</th>
                <th>Share</th>
                <th>Tokens</th>
              </tr>
            </thead>
            {summary.projects.length + summary.texts.length ? (
              summary.projects.map((project) => (
                <tbody key={project.id ?? ""}>
                  <tr className="us-project">
                    <th scope="rowgroup">{project.name}</th>
                    <td>{project.turns.toLocaleString()}</td>
                    <td>{formatPercent(share(project.total))}</td>
                    <td>{formatTokens(project.total)}</td>
                  </tr>
                  {project.threads.map((thread) => (
                    <tr key={thread.id}>
                      <td>
                        <button
                          className="us-name"
                          data-tip={project.archived ? undefined : "Open thread"}
                          disabled={project.archived}
                          onClick={() => select(thread.id)}
                        >
                          <Mark provider={thread.provider} />
                          <span className="clip">{thread.title}</span>
                        </button>
                      </td>
                      <td>{thread.turns.toLocaleString()}</td>
                      <td>{formatPercent(share(thread.total))}</td>
                      <td data-tip={thread.total.toLocaleString() + " tokens"}>
                        {formatTokens(thread.total)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              ))
            ) : (
              <tbody>{none(4)}</tbody>
            )}
            {summary.texts.length > 0 && (
              <tbody>
                <tr className="us-project">
                  <th scope="rowgroup">Generated text</th>
                  <td>{plural(totals.texts, "text")}</td>
                  <td>
                    {formatPercent(share(summary.texts.reduce((sum, text) => sum + text.total, 0)))}
                  </td>
                  <td>{formatTokens(summary.texts.reduce((sum, text) => sum + text.total, 0))}</td>
                </tr>
                {summary.texts.map(({ kind, total, count }) => (
                  <tr key={kind}>
                    <td>{textNames[kind]}</td>
                    <td>{plural(count, "text")}</td>
                    <td>{formatPercent(share(total))}</td>
                    <td data-tip={total.toLocaleString() + " tokens"}>{formatTokens(total)}</td>
                  </tr>
                ))}
              </tbody>
            )}
          </table>
        )}
      </section>
    </>
  );
}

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
}) {
  const { timeFormat } = usePreferences();
  const [{ metric, range }, setSaved] = useState(saved);
  const [project, setProject] = useState("");
  const [provider, setProvider] = useState<Provider | "">("");
  const [usage, setUsage] = useState<{ records: UsageRecord[]; archived: Thread[]; now: number }>();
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
    return () => el.close();
  }, []);
  function save(patch: Partial<Saved>) {
    const next = { metric, range, ...patch };
    setSaved(next);
    try {
      localStorage.setItem(STORAGE, JSON.stringify(next));
    } catch {}
  }
  const readUsage = () =>
    Promise.all([call("usage"), call("archivedThreads")]).then(
      ([records, archived]) => setUsage({ records, archived, now: Date.now() }),
      report,
    );
  useEffect(() => {
    void readUsage();
  }, [running, projects]);
  useEffect(() => {
    void readLimits().catch(report);
  }, []);
  function refresh() {
    setRefreshing(true);
    void (metric === "limits" ? readLimits(true).catch(report) : readUsage()).finally(() =>
      setRefreshing(false),
    );
  }
  const listed = projects.some((item) => item.id === project) ? project : "";
  // A project restored since the last read has its threads in both lists.
  const archived = new Set(projects.filter((item) => item.archived).map((item) => item.id));
  const everyThread = [
    ...threads,
    ...(usage?.archived.filter((thread) => archived.has(thread.project)) ?? []),
  ];
  const summary =
    usage &&
    summarize(entries(usage.records, everyThread), {
      range,
      now: usage.now,
      threads: everyThread,
      projects,
      project: listed || undefined,
      provider: provider || undefined,
    });
  const first = summary?.buckets[0];
  const last = summary?.buckets.at(-1);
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
          {metric === "tokens" && (
            <>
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
              <Select
                label="Provider"
                value={provider}
                options={[
                  ["", "All providers"],
                  ...providers.map((item) => [item, providerNames[item]] as const),
                ]}
                onChange={setProvider}
              />
              {first && last && (
                <span className="us-window-label clip">
                  {periodLabel(first.start, summary.resolution, timeFormat)} to{" "}
                  {periodLabel(last.start, summary.resolution, timeFormat)}
                </span>
              )}
            </>
          )}
          <span className="fill" />
          {metric === "tokens" && (
            <Segments
              label="Usage period"
              value={range}
              options={ranges}
              onChange={(range) => save({ range })}
            />
          )}
          <Segments
            label="Usage metric"
            value={metric}
            options={[
              ["tokens", "Tokens"],
              ["limits", "Limits"],
            ]}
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
          <button
            className="us-close"
            data-tip
            aria-label="Close"
            aria-keyshortcuts="Escape"
            onClick={shut}
          >
            <X />
          </button>
        </header>
        <div className="scroll fill">
          <div className="us-content">
            {metric === "limits" ? (
              <Limits limits={limits?.list} now={limits?.now ?? 0} timeFormat={timeFormat} />
            ) : summary ? (
              <Tokens {...{ summary, range, timeFormat, select }} />
            ) : (
              <p className="us-note">Reading usage…</p>
            )}
          </div>
        </div>
      </div>
    </dialog>
  );
}
