import type { ToolStep } from "../../../packages/agents";
import { isPreparation } from "./work";

// Host preparation is a separate activity. A failed operation stays visible
// on an unfolded terminal turn, even when surrounded by successful tools.
export function groupSteps(steps: ToolStep[], separateFailures: boolean) {
  const groups: ToolStep[][] = [];
  let batch: ToolStep[] | undefined;
  for (const step of steps) {
    if (isPreparation(step) || (separateFailures && step.status === "failed")) {
      groups.push([step]);
      batch = undefined;
    } else {
      if (!batch) {
        batch = [];
        groups.push(batch);
      }
      batch.push(step);
    }
  }
  return groups;
}

export function toolKind(step: ToolStep) {
  if (["Command", "Bash", "PowerShell"].includes(step.name)) return "command";
  if (step.changes?.length || ["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(step.name))
    return "edit";
  if (["Glob", "Grep"].includes(step.name)) return "search";
  if (["Search", "WebSearch"].includes(step.name)) return "web";
  return "tool";
}

// A live tool has a summary above its operation, even when it runs alone.
// Edits keep that summary after completion to show the unique file count.
export function needsToolGroup(steps: ToolStep[], liveIds: ReadonlySet<string>) {
  const first = steps[0];
  return (
    steps.length > 1 || (!isPreparation(first) && (liveIds.has(first.id) || toolKind(first) === "edit"))
  );
}

export function toolLabel(step: ToolStep, live = false) {
  const kind = toolKind(step);
  const icon = kind === "web" ? "search" : kind;
  const verbs = live
    ? { edit: "Editing", tool: "Using", search: "Searched", command: "Running" }
    : { edit: "Edited", tool: "Used", search: "Searched", command: "Ran" };
  const detail =
    icon === "tool"
      ? [step.name, step.detail].filter(Boolean).join(" ")
      : step.detail || step.changes?.map((c) => c.path).join(", ") || step.name;
  return step.status === "failed"
    ? ({ icon: "failed", verb: "Failed", detail } as const)
    : ({ icon, verb: verbs[icon], detail } as const);
}

type Kind = ReturnType<typeof toolKind>;
const formats: Record<Kind | "other", [string, string]> = {
  command: ["ran 1 command", "ran # commands"],
  edit: ["changed 1 file", "changed # files"],
  search: ["searched code 1 time", "searched code # times"],
  web: ["searched the web 1 time", "searched the web # times"],
  tool: ["used 1 tool", "used # tools"],
  other: ["performed 1 other action", "performed # other actions"],
};
const list = new Intl.ListFormat("en");

export function summarizeTools(steps: ToolStep[]) {
  const counts = new Map<Kind, number>();
  const paths = new Set<string>();
  let unnamed = 0;
  for (const step of steps) {
    const kind = toolKind(step);
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
    if (kind === "edit") {
      if (step.changes?.length) for (const change of step.changes) paths.add(change.path);
      else if (step.detail) paths.add(step.detail);
      else unnamed++;
    }
  }
  // Keep first-use order, prioritizing specific categories over generic tools.
  const primary = [...counts.keys()]
    .sort((a, b) => Number(a === "tool") - Number(b === "tool"))
    .slice(0, 2);
  const parts: string[] = [];
  let others = 0;
  function add(kind: Kind | "other", count: number) {
    parts.push(formats[kind][count === 1 ? 0 : 1].replace("#", String(count)));
  }
  for (const [kind, count] of counts) {
    if (!primary.includes(kind)) others += count;
    else add(kind, kind === "edit" ? paths.size + unnamed : count);
  }
  if (others) add("other", others);
  const text = list.format(parts);
  const kind = counts.size === 1 ? primary[0] : "mixed";
  return {
    icon: kind === "web" ? "search" : kind,
    text: text.charAt(0).toUpperCase() + text.slice(1),
  } as const;
}
