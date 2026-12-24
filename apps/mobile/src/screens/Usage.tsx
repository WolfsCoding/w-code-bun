import { useEffect, useMemo, useState } from "react";
import { ScrollView, StyleSheet, View as Box } from "react-native";
import type { UsageWindow } from "../../../../packages/protocol";
import {
  allowance,
  formatTokens,
  formatUsd,
  plural,
  providerNames,
  ranges,
  summarize,
  type Range,
  type Row as Counted,
} from "../../../workbench/usage/model";
import type { Phone } from "../core/phone";
import { creditsOf, outcomes, readUsage, reportsOf, type Credit } from "../core/usage";
import { Button, kit, Label, Pick, Problem, Row } from "../ui/kit";
import { useLoad, Waiting } from "../ui/load";
import { color } from "../ui/theme";
import { ComputerPage } from "./Place";
import { Confirm, Section } from "./Remarks";
import type { ScreenProps } from "./Threads";

export const Usage = ({ phone }: { phone: Phone }) => (
  <ComputerPage phone={phone} title="Usage">
    {({ session, view }) => (
      <ScrollView contentContainerStyle={kit.page}>
        <Limits {...{ phone, session, view }} />
        <Tokens {...{ phone, session, view }} />
      </ScrollView>
    )}
  </ComputerPage>
);

const paces = {
  ahead: "faster than the time passes",
  on: "on pace",
  under: "slower than the time passes",
};
function Window({ window, now }: { window: UsageWindow; now: number }) {
  const { left, refill, pace } = allowance(window, now);
  const facts = [
    window.resetsAt !== undefined && (refill ? "resets in " + refill : "resets now"),
    pace && "used " + paces[pace],
  ];
  return (
    <Box style={styles.window}>
      <Box style={styles.line}>
        <Label style={styles.grow}>{window.label}</Label>
        <Label style={styles.strong}>{left + "% left"}</Label>
      </Box>
      <Box style={styles.track}>
        <Box
          style={[styles.fill, { width: `${left}%` }, left < 10 && { backgroundColor: color.warning }]}
        />
      </Box>
      <Label style={kit.small}>{facts.filter(Boolean).join(" · ")}</Label>
    </Box>
  );
}
function Limits({ session, view }: ScreenProps) {
  const [round, setRound] = useState(0);
  const [credit, setCredit] = useState<Credit>();
  const [said, setSaid] = useState("");
  // The computer keeps an answer for a minute, unless it is asked for a fresh one.
  const read = useLoad(`${session.computer.id} ${round}`, async () => {
    const [limits, sources] = await Promise.all([
      session.call("usageLimits", round > 0),
      session.call("sourceLimits", round > 0),
    ]);
    return { limits, sources, now: Date.now() };
  });
  const { data } = read;
  const reports = data ? reportsOf(data.limits, data.sources, view.info?.accounts) : [];
  return (
    <>
      <Box style={styles.line}>
        <Box style={styles.grow}>
          <Section>Limits</Section>
        </Box>
        <Button style={kit.quiet} disabled={read.loading} onPress={() => setRound(round + 1)}>
          Refresh
        </Button>
      </Box>
      {!data && <Waiting load={read} />}
      {data && !reports.length && (
        <Label style={kit.small}>No CLI on this computer reported its limits.</Label>
      )}
      {!!said && <Label style={kit.small}>{said}</Label>}
      {reports.map((report) => (
        <Box key={report.id} style={styles.card}>
          <Label style={styles.strong}>
            {report.name + (report.source ? " · " + report.source : "")}
          </Label>
          <Problem>{report.error ?? ""}</Problem>
          {report.windows.map((window) => (
            <Window key={window.label} window={window} now={data!.now} />
          ))}
          {creditsOf(report, data!.now).map((credit) => (
            <Box key={credit.option ?? ""} style={styles.line}>
              <Label style={[kit.small, styles.grow]}>{credit.title}</Label>
              <Button onPress={() => setCredit(credit)}>Use…</Button>
            </Box>
          ))}
        </Box>
      ))}
      {credit && (
        <Confirm
          ask={{ title: "Use a reset credit?", text: credit.text, label: "Use credit" }}
          run={async () => {
            const { provider, account } = credit.ref;
            const outcome = await session.call("redeemReset", provider, credit.option, account);
            setSaid(outcomes[outcome]);
            setRound(round + 1);
          }}
          close={() => setCredit(undefined)}
        />
      )}
    </>
  );
}

let last: Range = "7";
const rangeTitles = ranges.map(([value, title]) => ({ value, title }));
function Tokens({ session, view }: ScreenProps) {
  const [range, setRange] = useState(last);
  const read = useLoad(session.computer.id, () => readUsage(session));
  const { data } = read;
  // The computer reads the logs of other sessions on while someone asks for them.
  useEffect(() => {
    let isOver = false;
    async function readLogs() {
      for (let isDone = false; !isDone && !isOver;) {
        const { done, total } = await session.call("readSessionLogs");
        isDone = done;
        if (done && total && !isOver) read.reload();
      }
    }
    void readLogs().catch(() => {});
    return () => {
      isOver = true;
    };
  }, []);
  const { threads, projects } = view;
  const summary = useMemo(
    () => data && summarize(data.all, { range, threads, projects, ...data }),
    [data, range],
  );
  if (!summary) return <Waiting load={read} />;
  const { totals, buckets, sessions } = summary;
  const peak = Math.max(1, ...buckets.map(({ total }) => total));
  const amount = ({ total, cost, unpriced }: Counted) =>
    formatTokens(total) + (cost ? " · " + formatUsd(cost) : unpriced ? " · no price" : "");
  const lists: [string, { name: string; row: Counted }[]][] = [
    ["Agents", summary.providers.map((row) => ({ name: providerNames[row.provider], row }))],
    ["Models", summary.models.map((row) => ({ name: row.model || "Unknown model", row }))],
    ["Projects", summary.projects.map((row) => ({ name: row.name, row }))],
  ];
  return (
    <>
      <Section>Tokens</Section>
      <Box style={styles.picks}>
        <Pick
          title="Range"
          value={range}
          choices={rangeTitles}
          onPick={(range) => setRange((last = range))}
        />
      </Box>
      <Problem>{read.problem}</Problem>
      <Box style={styles.card}>
        <Label style={styles.total}>{formatTokens(totals.total) + " tokens"}</Label>
        <Label style={kit.small}>
          {[
            formatUsd(totals.cost) + " at list prices",
            totals.unpriced ? formatTokens(totals.unpriced) + " without a price" : "",
            plural(totals.turns, "turn"),
            sessions ? plural(sessions, "session") + " outside W Code" : "",
          ]
            .filter(Boolean)
            .join(" · ")}
        </Label>
        <Box
          style={styles.chart}
          role="img"
          aria-label={`Tokens by ${summary.resolution}, ${formatTokens(peak)} at most`}
        >
          {buckets.map(({ start, total }) => (
            <Box
              key={start}
              style={[styles.bar, { height: total ? `${Math.max(3, (total / peak) * 100)}%` : 1 }]}
            />
          ))}
        </Box>
        <Box style={styles.line}>
          <Label style={[kit.small, styles.grow]}>{when(buckets[0].start, summary.resolution)}</Label>
          <Label style={kit.small}>{when(buckets.at(-1)!.start, summary.resolution)}</Label>
        </Box>
      </Box>
      {lists.map(
        ([title, rows]) =>
          rows.length > 0 && (
            <Box key={title}>
              <Section>{title}</Section>
              {rows.map(({ name, row }, i) => (
                <Box key={i} style={styles.entry}>
                  <Label style={styles.grow} lines={1}>
                    {name}
                  </Label>
                  <Label style={kit.small}>{amount(row)}</Label>
                </Box>
              ))}
            </Box>
          ),
      )}
    </>
  );
}
const when = (time: number, resolution: "hour" | "day") =>
  resolution === "hour"
    ? new Date(time).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : new Date(time).toLocaleDateString([], { month: "short", day: "numeric" });
const styles = StyleSheet.create({
  card: { gap: 12, padding: 14, borderRadius: 12, backgroundColor: color.bar },
  line: { flexDirection: "row", alignItems: "center", gap: 12 },
  grow: { flex: 1 },
  strong: { fontWeight: "600" },
  window: { gap: 6 },
  track: { height: 8, borderRadius: 4, backgroundColor: color.edge, overflow: "hidden" },
  fill: { height: 8, borderRadius: 4, backgroundColor: color.blue },
  picks: { borderRadius: 12, backgroundColor: color.bar, overflow: "hidden" },
  total: { fontSize: 24, lineHeight: 30, fontWeight: "600" },
  chart: { height: 90, flexDirection: "row", alignItems: "flex-end", gap: 2 },
  bar: { flex: 1, borderTopLeftRadius: 2, borderTopRightRadius: 2, backgroundColor: color.blue },
  entry: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 40 },
});
