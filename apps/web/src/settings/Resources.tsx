import { useEffect, useState } from "react";
import { formatBytes, type ResourceSample } from "@w-code/diagnostics";
import { call } from "../app/api";
import { clock, type TimeFormat } from "../app/time";
import { t } from "../i18n";
import { scale } from "../usage/model";
import { Row } from "./Controls";
import { Select } from "../ui/Select";

const EVERY = 15000;
const MINUTE = 60000;
const WIDTH = 400;
const HEIGHT = 96;
const TOP = 6;
type Period = "5" | "15" | "30" | "60";

/** Steps of 1, 2 or 5 in the unit the peak is shown in. */
function bytesScale(peak: number) {
  const unit = 1024 ** Math.floor(Math.log2(Math.max(1, peak)) / 10);
  const { max, ticks } = scale(peak / unit, 0.1, 2);
  return { max: max * unit, ticks: ticks.map((tick) => tick * unit) };
}
const charts = {
  memory: { title: () => t("Memory"), format: formatBytes, scale: bytesScale },
  cpu: {
    title: () => t("CPU"),
    format: (value: number) => value.toFixed(1) + "%",
    scale: (peak: number) => scale(peak, 1, 2),
  },
};

function Chart({
  part,
  samples,
  from,
  to,
  format: timeFormat,
}: {
  part: keyof typeof charts;
  samples: ResourceSample[];
  from: number;
  to: number;
  format: TimeFormat;
}) {
  const [hover, setHover] = useState<number>();
  const { title, format, scale } = charts[part];
  const peak = Math.max(...samples.map((sample) => sample[part]));
  const { max, ticks } = scale(peak);
  const x = (time: number) => ((time - from) / (to - from)) * WIDTH;
  const y = (value: number) => (max ? HEIGHT - (value / max) * (HEIGHT - TOP) : HEIGHT);
  // Nothing was measured while the computer slept, so no line crosses that time.
  const runs: ResourceSample[][] = [];
  for (const sample of samples) {
    const run = runs.at(-1);
    if (run && sample.time - run.at(-1)!.time < 4 * EVERY) run.push(sample);
    else runs.push([sample]);
  }
  const lines = runs.map((run) => ({
    start: x(run[0].time),
    end: x(run.at(-1)!.time),
    path:
      "M" + run.map((sample) => `${x(sample.time).toFixed(2)},${y(sample[part]).toFixed(2)}`).join("L"),
  }));
  const now = samples.at(-1)!;
  const near =
    hover === undefined
      ? undefined
      : samples.reduce((best, sample) =>
          Math.abs(sample.time - hover) < Math.abs(best.time - hover) ? sample : best,
        );
  const summary = t("{now} now, {peak} at most", { now: format(now[part]), peak: format(peak) });
  return (
    <figure className="diag-chart" role="img" aria-label={title() + ": " + summary}>
      <figcaption>
        {title()} <span>{summary}</span>
      </figcaption>
      <div className="diag-axis">
        {ticks.map((tick) => (
          <span key={tick} style={{ top: (y(tick) / HEIGHT) * 100 + "%" }}>
            {tick ? format(tick) : "0"}
          </span>
        ))}
      </div>
      <div
        className="diag-plot"
        onPointerMove={({ currentTarget, clientX }) => {
          const { left, width } = currentTarget.getBoundingClientRect();
          setHover(from + ((clientX - left) / width) * (to - from));
        }}
        onPointerLeave={() => setHover(undefined)}
      >
        <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none">
          {ticks.map((tick) => (
            <line key={tick} className="diag-grid" x1={0} x2={WIDTH} y1={y(tick)} y2={y(tick)} />
          ))}
          {lines.map(({ start, end, path }) => (
            <g key={start}>
              <path className="diag-area" d={`${path}L${end},${HEIGHT}L${start},${HEIGHT}Z`} />
              <path className="diag-line" d={path} />
            </g>
          ))}
          {near && (
            <line className="diag-cursor" x1={x(near.time)} x2={x(near.time)} y1={0} y2={HEIGHT} />
          )}
        </svg>
        {near && (
          <div
            className="diag-tip"
            data-side={x(near.time) > WIDTH / 2 ? "left" : "right"}
            style={{ left: (x(near.time) / WIDTH) * 100 + "%" }}
          >
            {clock(near.time, timeFormat, { hour: "numeric", minute: "2-digit", second: "2-digit" })}
            <b>{format(near[part])}</b>
          </div>
        )}
      </div>
      <div className="diag-times">
        <span>{clock(from, timeFormat)}</span>
        <span>{clock(to, timeFormat)}</span>
      </div>
    </figure>
  );
}

/** What the app and all it started used over the last hour. `read` changes with a new report. */
export function ResourceHistory({ read, format, machine }: { read: unknown; format: TimeFormat; machine?: string }) {
  const [history, setHistory] = useState<ResourceSample[]>();
  const [failure, setFailure] = useState("");
  const [period, setPeriod] = useState<Period>("15");
  useEffect(() => {
    let active = true;
    const load = () =>
      void (machine ? call("linkedMaintenance", machine, "resourceHistory", []) as Promise<ResourceSample[]> : call("resourceHistory")).then(
        (next) => {
          if (!active) return;
          setHistory(next);
          setFailure("");
        },
        (error: Error) => active && setFailure(error.message),
      );
    load();
    const timer = setInterval(() => document.hidden || load(), EVERY);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [read]);
  const to = history?.at(-1)?.time ?? 0;
  const from = to - Number(period) * MINUTE;
  const samples = history?.filter(({ time }) => time >= from) ?? [];
  return (
    <Row
      id="resources"
      title={t("Memory and CPU")}
      description={
        failure ||
        (!history
          ? t("Checking…")
          : samples.length > 1
            ? t("What W Code and everything it started used, measured every 15 seconds since it opened.")
            : t("The first measurements come within a minute."))
      }
      below={
        samples.length > 1 && (
          <div className="diag-charts">
            <Chart part="memory" {...{ samples, from, to, format }} />
            <Chart part="cpu" {...{ samples, from, to, format }} />
          </div>
        )
      }
    >
      <Select
        label={t("Period")}
        value={period}
        options={[
          ["5", t("Last 5 minutes")],
          ["15", t("Last 15 minutes")],
          ["30", t("Last 30 minutes")],
          ["60", t("Last hour")],
        ]}
        onChange={setPeriod}
      />
    </Row>
  );
}
