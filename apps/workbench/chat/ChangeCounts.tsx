import type { ToolStep } from "../../../packages/agents";

type Changes = NonNullable<ToolStep["changes"]>;

/** How many lines the changes added and removed, where the agent said so. */
export function ChangeCounts({ changes }: { changes: Changes }) {
  const sum = (key: "added" | "removed") =>
    changes.reduce((total, change) => total + (change[key] ?? 0), 0);
  if (!changes.some(({ added, removed }) => added !== undefined || removed !== undefined)) return null;
  const [added, removed] = [sum("added"), sum("removed")];
  return (
    <span className="chat-counts" role="img" aria-label={`${added} added, ${removed} removed`}>
      <span>+{added}</span>
      <span>−{removed}</span>
    </span>
  );
}
