import { useState } from "react";
import type { Provider } from "../../../packages/protocol";
import { clock, type TimeFormat } from "../time";
import { formatTokens, providerNames, scale, type Summary } from "./model";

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
  const day = new Date(start).toLocaleDateString([], { month: "short", day: "numeric" });
  return resolution === "hour" ? day + ", " + clock(start, format, { hour: "numeric" }) : day;
}

export function UsageChart({
  summary: { buckets, resolution },
  shown,
  timeFormat,
}: {
  summary: Summary;
  /** The providers with usage, largest first. Each keeps its own color. */
  shown: Provider[];
  timeFormat?: TimeFormat;
}) {
  const [hover, setHover] = useState<number>();
  const peak = buckets.reduce(
    (max, bucket) => Math.max(max, ...shown.map((provider) => bucket.byProvider[provider])),
    0,
  );
  const { max, ticks } = scale(peak);
  const x = (index: number) => (buckets.length < 2 ? 0 : (index * WIDTH) / (buckets.length - 1));
  const y = (value: number) => (max ? HEIGHT - (value / max) * (HEIGHT - TOP) : HEIGHT);
  const lines = shown.map((provider) => ({
    provider,
    line: curve(buckets.map((bucket, i) => ({ x: x(i), y: y(bucket.byProvider[provider]) }))),
  }));
  const label = (index: number) => periodLabel(buckets[index].start, resolution, timeFormat);
  const active = hover === undefined ? undefined : buckets[hover];
  const caption = (resolution === "hour" ? "Hourly" : "Daily") + " processed tokens by provider";
  return (
    <div className="us-chart">
      <div className="us-axis" aria-hidden="true">
        {ticks.map((tick) => (
          <span key={tick} style={{ top: (y(tick) / HEIGHT) * 100 + "%" }}>
            {formatTokens(tick)}
          </span>
        ))}
      </div>
      <div
        className="us-plot"
        onPointerMove={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          const part = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width));
          setHover(Math.round(part * (buckets.length - 1)));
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
          {hover !== undefined && (
            <line className="us-cursor" x1={x(hover)} x2={x(hover)} y1={TOP} y2={HEIGHT} />
          )}
        </svg>
        {active && hover !== undefined && (
          <div
            className="us-tip"
            data-side={hover > (buckets.length - 1) / 2 ? "left" : "right"}
            style={{ left: (x(hover) / WIDTH) * 100 + "%" }}
          >
            <span>{label(hover)}</span>
            {shown.map((provider) => (
              <span key={provider} className="row">
                <span className="us-dot" data-provider={provider} />
                {providerNames[provider]}
                <b>{formatTokens(active.byProvider[provider])}</b>
              </span>
            ))}
            {shown.length > 1 && (
              <span className="row us-tip-total">
                Total<b>{formatTokens(active.total)}</b>
              </span>
            )}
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
        <caption>{caption}</caption>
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
                <td key={provider}>{bucket.byProvider[provider].toLocaleString()}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
