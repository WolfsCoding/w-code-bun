import { useState } from "react";
import type { TimeFormat } from "../app/time";
import { chartTitle, periodLabel, UsageChart } from "./Chart";
import { Mark } from "./LimitsTab";
import { Segments } from "../ui/Segments";
import {
  costTypes,
  formatPercent,
  formatTokens,
  formatUsd,
  plural,
  providerNames,
  tokenTypes,
  type Metric,
  type Range,
  type Row,
  type Summary,
} from "./model";

type Breakdown = "model" | "time" | "thread";
const textNames = {
  title: "Thread titles",
  commit: "Commit messages",
  suggestion: "Suggested prompts",
  pull: "Pull requests",
  guide: "Review guides",
  branch: "Branch names",
};
const exact = (tokens: number) => tokens.toLocaleString("en-US") + " tokens";
const money = ({ cost, unpriced }: Row) => (unpriced > 0 && !cost ? "Unpriced" : formatUsd(cost));

function ShareBar({
  label,
  segments,
  format,
}: {
  label: string;
  segments: ReturnType<typeof tokenTypes>;
  format: (value: number) => string;
}) {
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
            data-tip={label + " · " + format(value) + " · " + formatPercent(value / total)}
            style={{ flex: (value / total) * 100 + " 1 0" }}
          />
        ))}
      </div>
      <ul aria-label={label}>
        {shown.map(({ label, value, kind }) => (
          <li key={label} className="row">
            <span data-kind={kind} />
            <span>{label}</span>
            <b>{format(value)}</b>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The Cost and the Tokens tab: the same page, ranked and drawn by the one or the other. */
export function TokensTab({
  summary,
  metric,
  range,
  timeFormat,
  select,
  own,
  setPrice,
}: {
  summary: Summary;
  metric: Metric;
  range: Range;
  timeFormat?: TimeFormat;
  select: (id: string) => void;
  /** The models the user priced. */
  own: Record<string, unknown>;
  /** Opens the price editor, with a row for the model if one is given. */
  setPrice: (model?: string) => void;
}) {
  const [breakdown, setBreakdown] = useState<Breakdown>("model");
  const { totals, resolution } = summary;
  const costs = metric === "cost";
  const shown = summary.providers.map((item) => item.provider);
  const value = (row: Row) => (costs ? row.cost : row.total);
  const whole = value(totals);
  const share = (row: Row) => formatPercent(whole ? value(row) / whole : 0);
  const peak = summary.models[0] ? value(summary.models[0]) : 0;
  const period = resolution === "hour" ? "Hour" : "Day";
  const periods = summary.buckets.filter((bucket) => bucket.total > 0).toReversed();
  const texts = summary.texts.reduce(
    (sum, text) => ({
      total: sum.total + text.total,
      cost: sum.cost + text.cost,
      unpriced: sum.unpriced + text.unpriced,
    }),
    { total: 0, cost: 0, unpriced: 0 },
  );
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
  const figures = (row: Row, model?: string) => (
    <>
      <td className="us-cost" data-tip={model && Object.hasOwn(own, model) ? "Your price" : undefined}>
        {model && row.unpriced > 0 ? (
          <button className="us-set" onClick={() => setPrice(model)}>
            Set price
          </button>
        ) : (
          money(row)
        )}
      </td>
      <td className="us-optional">{share(row)}</td>
      <td data-tip={exact(row.total)}>{formatTokens(row.total)}</td>
    </>
  );
  const columns = (
    <>
      <th>Cost</th>
      <th className="us-optional">Share</th>
      <th>Tokens</th>
    </>
  );
  return (
    <>
      <section className="us-overview">
        <div>
          <p className="us-total" data-tip={exact(totals.total)}>
            {costs ? money(totals) : formatTokens(totals.total)}
          </p>
          <p className="us-sub">
            {plural(totals.turns, "turn")} ·{" "}
            {plural(
              summary.projects.flatMap((project) => project.threads.filter((row) => !row.outside))
                .length,
              "thread",
            )}
            {summary.sessions > 0 && " · " + plural(summary.sessions, "session") + " outside W Code"}
            {totals.texts > 0 && " · " + plural(totals.texts, "generated text")}
            {costs && " · API estimate"}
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
                  <b data-tip={exact(item.total)}>{costs ? money(item) : formatTokens(item.total)}</b>
                </dd>
                <dd className="us-part">
                  {share(item)}{" "}
                  {costs
                    ? "of cost · " + formatTokens(item.total) + " tokens"
                    : "of tokens · " + money(item)}
                  {item.sessions > 0 && " · " + plural(item.sessions, "outside session")}
                </dd>
              </div>
            ))}
          </dl>
        </div>
        <div className="us-figure">
          <h3>{chartTitle(metric, resolution)}</h3>
          <UsageChart {...{ summary, metric, shown, timeFormat }} />
        </div>
      </section>
      {costs && totals.unpriced > 0 && (
        <p className="us-note">
          The estimate leaves out {formatTokens(totals.unpriced)} tokens of models without a known price.
        </p>
      )}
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
              <dd data-tip={exact(value)}>{formatTokens(value)}</dd>
            </div>
          ))}
          <div>
            <dt>Cache savings</dt>
            <dd>{formatUsd(totals.saved)}</dd>
          </div>
        </dl>
      </section>
      <ShareBar
        label={costs ? "Cost by type" : "Tokens by type"}
        segments={costs ? costTypes(totals) : types}
        format={costs ? formatUsd : formatTokens}
      />
      <section>
        <div className="us-heading row">
          <h3 className="fill">Breakdown</h3>
          <button onClick={() => setPrice()}>Model prices…</button>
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
          <table className="us-table us-models">
            <thead>
              <tr>
                <th>#</th>
                <th className="us-wide">Model</th>
                {columns}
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
                        {value(model) > 0 && (
                          <span className="us-bar" data-provider={model.provider}>
                            <span style={{ width: `max(8px, ${(value(model) / peak) * 100}%)` }} />
                          </span>
                        )}
                      </td>
                      {figures(model, model.model)}
                    </tr>
                  ))
                : none(5)}
            </tbody>
          </table>
        )}
        {breakdown === "time" && (
          <div className="us-sideways" tabIndex={0} role="group" aria-label={"Usage by " + period}>
            <table className="us-table">
              <thead>
                <tr>
                  <th className="us-wide">{period}</th>
                  {shown.map((provider) => (
                    <th key={provider}>{providerNames[provider]}</th>
                  ))}
                  <th>Total</th>
                  <th>Tokens</th>
                </tr>
              </thead>
              <tbody>
                {periods.length
                  ? periods.map((bucket) => (
                      <tr key={bucket.start}>
                        <td className="us-cost">{periodLabel(bucket.start, resolution, timeFormat)}</td>
                        {shown.map((provider) => (
                          <td key={provider}>{money(bucket.byProvider[provider])}</td>
                        ))}
                        <td className="us-cost">{money(bucket)}</td>
                        <td data-tip={exact(bucket.total)}>{formatTokens(bucket.total)}</td>
                      </tr>
                    ))
                  : none(shown.length + 3)}
              </tbody>
            </table>
          </div>
        )}
        {breakdown === "thread" && (
          <table className="us-table">
            <thead>
              <tr>
                <th className="us-wide">Thread</th>
                {columns}
              </tr>
            </thead>
            {summary.projects.length + summary.texts.length ? (
              summary.projects.map((project) => (
                <tbody key={project.id ?? project.name}>
                  <tr className="us-project">
                    <th scope="rowgroup" className="us-wide">
                      {project.name}
                    </th>
                    {figures(project)}
                  </tr>
                  {project.threads.map((thread) => (
                    <tr key={thread.id}>
                      <td className="us-wide">
                        {thread.outside ? (
                          <span className="row us-name">
                            <Mark provider={thread.provider} />
                            {project.id === undefined
                              ? providerNames[thread.provider]
                              : providerNames[thread.provider] + " outside W Code"}
                          </span>
                        ) : (
                          <button
                            className="us-name"
                            data-tip={project.archived ? undefined : "Open thread"}
                            disabled={project.archived}
                            onClick={() => select(thread.id)}
                          >
                            <Mark provider={thread.provider} />
                            <span className="clip">{thread.title}</span>
                          </button>
                        )}
                      </td>
                      {figures(thread)}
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
                  <th scope="rowgroup" className="us-wide">
                    Generated text
                  </th>
                  {figures(texts)}
                </tr>
                {summary.texts.map((text) => (
                  <tr key={text.kind}>
                    <td className="us-wide">
                      {textNames[text.kind]} ({text.count.toLocaleString("en-US")})
                    </td>
                    {figures(text)}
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
