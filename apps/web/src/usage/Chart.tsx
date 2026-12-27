import { useState } from "react";
import type { UsageAgent } from "@w-code/contracts";
import { clock, type TimeFormat } from "../app/time";
import { Mark } from "./LimitsTab";
import { formatTokens, formatUsd, providerNames, scale, type Metric, type Summary } from "./model";

const WIDTH = 960;
const HEIGHT = 260;
const TOP = 8;
type Point = { x: number; y: number };

// A monotone cubic through the points: it never dips below zero between two buckets.
function curve(points: Point[]) {
  if (points.length < 2) return "";
  const slopes = points.slice(1).map((to, i) => (to.y - points[i].y) / (to.x - points[i].x));
  const tangents = points.map((_, i) => {
    const before = slopes[i - 1] ?? slopes[i];
    const after = slopes[i] ?? before;
    return before * after <= 0 ? 0 : (before + after) / 2;
  });
  slopes.forEach((slope, i) => {
    if (slope === 0) tangents[i] = tangents[i + 1] = 0;
    else {
      const a = tangents[i] / slope;
      const b = tangents[i + 1] / slope;
      const size = a * a + b * b;
      if (size > 9) {
        tangents[i] = (3 / Math.sqrt(size)) * a * slope;
        tangents[i + 1] = (3 / Math.sqrt(size)) * b * slope;
      }
    }
  });
  const at = ({ x, y }: Point) => x.toFixed(2) + "," + y.toFixed(2);
  return points.slice(1).reduce(
    (path, to, i) => {
      const from = points[i];
      const third = (to.x - from.x) / 3;
      const out = { x: from.x + third, y: from.y + tangents[i] * third };
      const into = { x: to.x - third, y: to.y - tangents[i + 1] * third };
      return path + " C" + at(out) + " " + at(into) + " " + at(to);
    },
    "M" + at(points[0]),
  );
}

export function periodLabel(start: number, resolution: Summary["resolution"], format?: TimeFormat) {
  const day = new Date(start).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return resolution === "hour" ? day + ", " + clock(start, format, { hour: "numeric" }) : day;
}

const units = {
  cost: { figure: "cost", format: formatUsd, least: 0.01, caption: "cost" },
  tokens: { figure: "total", format: formatTokens, least: 1, caption: "processed tokens" },
} as const;
export const chartTitle = (metric: Metric, resolution: Summary["resolution"]) =>
  (resolution === "hour" ? "Hourly " : "Daily ") + units[metric].caption;

export function UsageChart({
  summary: { buckets, resolution },
  metric,
  shown,
  timeFormat,
}: {
  summary: Summary;
  metric: Metric;
  /** The providers with usage, largest first. Each keeps its own color. */
  shown: UsageAgent[];
  timeFormat?: TimeFormat;
}) {
  const [hover, setHover] = useState<{ index: number; x: number; y: number; side: string }>();
  const { figure, format, least } = units[metric];
  const peak = buckets.reduce(
    (max, bucket) => Math.max(max, ...shown.map((provider) => bucket.byProvider[provider][figure])),
    0,
  );
  const { max, ticks } = scale(peak, least);
  const x = (index: number) => (buckets.length < 2 ? 0 : (index * WIDTH) / (buckets.length - 1));
  const y = (value: number) => (max ? HEIGHT - (value / max) * (HEIGHT - TOP) : HEIGHT);
  const lines = shown.map((provider) => ({
    provider,
    line: curve(buckets.map((bucket, i) => ({ x: x(i), y: y(bucket.byProvider[provider][figure]) }))),
  }));
  const label = (index: number) => periodLabel(buckets[index].start, resolution, timeFormat);
  const active = hover && buckets[hover.index];
  return (
    <div className="us-chart">
      <div className="us-axis" aria-hidden="true">
        {ticks.map((tick) => (
          <span key={tick} style={{ top: (y(tick) / HEIGHT) * 100 + "%" }}>
            {tick ? format(tick) : "0"}
          </span>
        ))}
      </div>
      <div
        className="us-plot"
        onPointerMove={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          const left = Math.min(box.width, Math.max(0, e.clientX - box.left));
          const top = Math.min(box.height, Math.max(0, e.clientY - box.top));
          setHover({
            index: Math.round((left / box.width) * (buckets.length - 1)),
            x: left,
            y: top,
            side:
              (top > box.height / 2 ? "top" : "bottom") + (left > box.width / 2 ? " left" : " right"),
          });
        }}
        onPointerLeave={() => setHover(undefined)}
      >
        <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" aria-hidden="true">
          {ticks.map((tick) => (
            <line key={tick} className="us-grid" x1={0} x2={WIDTH} y1={y(tick)} y2={y(tick)} />
          ))}
          {lines.map(({ provider, line }) => (
            <path
              key={provider}
              className="us-area"
              data-provider={provider}
              d={line && line + ` L${WIDTH},${HEIGHT} L0,${HEIGHT} Z`}
            />
          ))}
          {lines.map(({ provider, line }) => (
            <path key={provider} className="us-line" data-provider={provider} d={line} />
          ))}
          {active && (
            <line className="us-cursor" x1={x(hover.index)} x2={x(hover.index)} y1={TOP} y2={HEIGHT} />
          )}
        </svg>
        {active && (
          <div className="us-tip" data-side={hover.side} style={{ left: hover.x, top: hover.y }}>
            <span>{label(hover.index)}</span>
            {shown.map((provider) => (
              <span key={provider} className="row">
                <Mark provider={provider} />
                {providerNames[provider]}
                <b>{format(active.byProvider[provider][figure])}</b>
              </span>
            ))}
            <span className="row us-tip-total">
              Total<b>{format(active[figure])}</b>
            </span>
          </div>
        )}
      </div>
      <div className="us-periods" aria-hidden="true">
        {[0, Math.floor(buckets.length / 2), buckets.length - 1].map((index, i) => (
          <span key={i}>{label(index)}</span>
        ))}
      </div>
      {/* The plot answers the pointer only. This table holds the same figures for a screen reader. */}
      <table className="us-hidden">
        <caption>{chartTitle(metric, resolution)} by provider</caption>
        <thead>
          <tr>
            <th scope="col">{resolution === "hour" ? "Hour" : "Day"}</th>
            {shown.map((provider) => (
              <th key={provider} scope="col">
                {providerNames[provider]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {buckets.map((bucket, i) => (
            <tr key={bucket.start}>
              <th scope="row">{label(i)}</th>
              {shown.map((provider) => (
                <td key={provider}>
                  {metric === "cost"
                    ? formatUsd(bucket.byProvider[provider].cost)
                    : bucket.byProvider[provider].total.toLocaleString("en-US")}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
