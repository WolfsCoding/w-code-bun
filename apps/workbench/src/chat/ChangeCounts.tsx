import type { ToolStep } from "@w-code/agents";

type Changes = NonNullable<ToolStep["changes"]>;

/** How many lines the changes added and removed, where the agent said so. */
export function ChangeCounts({ changes }: { changes: Changes }) {
  const sum = (key: "added" | "removed") =>
    changes.reduce((total, change) => total + (change[key] ?? 0), 0);
  if (!changes.some(({ added, removed }) => added !== undefined || removed !== undefined)) return null;
  return <LineCounts added={sum("added")} removed={sum("removed")} />;
}

export const LineCounts = ({ added, removed }: { added: number; removed: number }) => (
  <span className="chat-counts" role="img" aria-label={`${added} added, ${removed} removed`}>
    <span data-none={!added || undefined}>+{added}</span>
    <span data-none={!removed || undefined}>−{removed}</span>
  </span>
);
