import type { ToolStep } from "@w-code/agents";

type Changes = NonNullable<ToolStep["changes"]>;

/** How many lines the changes added and removed, where the agent said so. */
export function ChangeCounts({ changes }: { changes: Changes }) {
  const sum = (key: "added" | "removed") =>
    changes.reduce((total, change) => total + (change[key] ?? 0), 0);
  if (!changes.some(({ added, removed }) => added !== undefined || removed !== undefined)) return null;
  return <LineCounts added={sum("added")} removed={sum("removed")} />;
}

// T3 Code's DiffStatLabel keeps exact totals until they would crowd out the comparison label.
const exact = new Intl.NumberFormat();
const decimal = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
export function diffTotal(value: number) {
  if (value < 100_000) return exact.format(value);
  if (value < 999_500) return decimal.format(Math.round(value / 1000)) + "k";
  const scale = value < 999_500_000 ? 1_000_000 : 1_000_000_000;
  const units = value / scale;
  return (
    decimal.format(units < 10 ? Math.round(units * 10) / 10 : Math.round(units)) +
    (scale === 1_000_000 ? "m" : "b")
  );
}

export const LineCounts = ({
  added,
  removed,
  format = String,
}: {
  added: number;
  removed: number;
  format?: (count: number) => string;
}) => (
  <span className="chat-counts" role="img" aria-label={`${added} added, ${removed} removed`}>
    <span data-none={!added || undefined}>+{format(added)}</span>
    <span data-none={!removed || undefined}>−{format(removed)}</span>
  </span>
);
