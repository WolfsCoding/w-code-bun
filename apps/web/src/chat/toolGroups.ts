import type { ToolStep } from "@w-code/agents";
import type { Message } from "@w-code/contracts";
import { sentMessage } from "@w-code/contracts/sent";
import { isPreparation } from "./work";

type WorkMessage = NonNullable<Message["workMessages"]>[number];
export type WorkItem = ToolStep | WorkMessage;

/** Apply one burst in first-seen order, keeping the latest status of each tool. */
export function updateSteps(steps: ToolStep[] = [], updates: Map<string, ToolStep>) {
  if (!steps.length) return [...updates.values()];
  if (updates.size === 1) {
    const step = updates.values().next().value!;
    const index = steps.findLastIndex((item) => item.id === step.id);
    return index < 0 ? [...steps, step] : steps.with(index, step);
  }
  const next = steps.slice();
  const pending = new Map(updates);
  for (let i = steps.length - 1; i >= 0 && pending.size; i--) {
    const step = pending.get(steps[i].id);
    if (step) {
      next[i] = step;
      pending.delete(step.id);
    }
  }
  for (const step of pending.values()) next.push(step);
  return next;
}

/**
 * Messages and answers the user sent into the turn, and what the agent sent with `send_to_user`.
 * They stay in sight like the conversation.
 */
export const staysInSight = (item: WorkItem) =>
  "stepIndex" in item ? !!item.steer : !!item.asked || !!sentMessage(item);

// Each message is anchored before the next distinct tool, independent of how
// many status updates arrive for earlier tools. Equal positions retain order.
export function orderedWork(message: Message, inlineAnswer: boolean): WorkItem[] {
  const { steps = [], workMessages = [], answerStepIndex, answerWorkIndex, text } = message;
  if (!workMessages.length && !inlineAnswer) return steps;
  const messages = workMessages.slice();
  if (inlineAnswer && answerStepIndex !== undefined)
    messages.splice(answerWorkIndex ?? messages.length, 0, { stepIndex: answerStepIndex, text });
  const items: WorkItem[] = [];
  let next = 0;
  for (const entry of messages) {
    while (next < entry.stepIndex && next < steps.length) items.push(steps[next++]);
    items.push(entry);
  }
  while (next < steps.length) items.push(steps[next++]);
  return items;
}

// wc-threads keeps failures first seen after the answer outside the work fold.
// The final answer itself renders after all sections. An earlier tool's result
// keeps its original index, even if the failure event came after the answer.
// What was said to and by the user meanwhile stays in the conversation as well.
export function completedSections(items: WorkItem[], answerStepIndex?: number) {
  const sections: { items: WorkItem[]; fold: boolean }[] = [];
  let start = 0;
  const answered =
    answerStepIndex !== undefined && Number.isInteger(answerStepIndex) && answerStepIndex >= 0
      ? answerStepIndex
      : Infinity;
  let toolIndex = 0;
  for (const [i, item] of items.entries()) {
    const late = !("stepIndex" in item) && toolIndex++ >= answered && item.status === "failed";
    if (!late && !staysInSight(item)) continue;
    if (i > start) sections.push({ items: items.slice(start, i), fold: true });
    sections.push({ items: [item], fold: false });
    start = i + 1;
  }
  if (start < items.length) sections.push({ items: start ? items.slice(start) : items, fold: true });
  return sections;
}

// Host preparation is a separate activity. A failed operation stays visible
// on an unfolded terminal turn, even when surrounded by successful tools.
export function groupSteps(steps: WorkItem[], separateFailures: boolean) {
  const groups: (ToolStep[] | WorkMessage)[] = [];
  let batch: ToolStep[] | undefined;
  for (const [i, step] of steps.entries()) {
    const sent = "stepIndex" in step ? undefined : sentMessage(step);
    if ("stepIndex" in step) {
      groups.push(step);
      batch = undefined;
    } else if (sent) {
      groups.push({ stepIndex: i, text: sent });
      batch = undefined;
    } else if (isPreparation(step) || step.asked || (separateFailures && step.status === "failed")) {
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

/** The tool of W Code itself in a step's name. Each agent joins the server and the tool its own way. */
const ownTool = ({ name }: ToolStep) => name.match(/(?:^|[@_ ])w-code(?:_{1,3}|\/)(\w+)/)?.[1];

export function toolKind(step: ToolStep) {
  if (ownTool(step)) return "app";
  if (["Command", "Bash", "PowerShell"].includes(step.name)) return "command";
  if (step.changes?.length || ["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(step.name))
    return "edit";
  if (["Read", "NotebookRead", "View image"].includes(step.name)) return "read";
  if (["Glob", "Grep", "Search files"].includes(step.name)) return "search";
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
  if (step.asked) return { icon: "tool", verb: "Answered", detail: step.detail ?? "" } as const;
  const icon = toolKind(step);
  const failed = step.status === "failed";
  const about = step.detail === step.name ? undefined : step.detail;
  if (icon === "app") {
    const [first, ...rest] = ownTool(step)!.split(/_+/);
    const verb = failed ? "Failed to " + first : first.charAt(0).toUpperCase() + first.slice(1);
    return { icon, verb, detail: [...rest, about].filter(Boolean).join(" ") } as const;
  }
  // The tools of an MCP server are named mcp__server__some_tool.
  const name = step.name.startsWith("mcp__") ? step.name.slice(5).replace(/_+/g, " ") : step.name;
  const detail =
    icon === "tool"
      ? [name, about].filter(Boolean).join(" ")
      : step.detail || step.changes?.map((c) => c.path).join(", ") || step.name;
  return { icon, verb: verbs[icon][failed ? 2 : live ? 0 : 1], detail } as const;
}

type Kind = ReturnType<typeof toolKind>;
const verbs: Record<Exclude<Kind, "app">, [live: string, done: string, failed: string]> = {
  command: ["Running", "Ran", "Failed to run"],
  edit: ["Editing", "Edited", "Failed to edit"],
  read: ["Reading", "Read", "Failed to read"],
  search: ["Searching", "Searched", "Failed to search"],
  web: ["Searching", "Searched", "Failed to search"],
  tool: ["Using", "Used", "Failed to use"],
};
const formats: Record<Kind | "other", [string, string]> = {
  command: ["ran 1 command", "ran # commands"],
  edit: ["changed 1 file", "changed # files"],
  read: ["read 1 file", "read # files"],
  search: ["searched code 1 time", "searched code # times"],
  web: ["searched the web 1 time", "searched the web # times"],
  app: ["used W Code 1 time", "used W Code # times"],
  tool: ["used 1 tool", "used # tools"],
  other: ["performed 1 other action", "performed # other actions"],
};
const list = new Intl.ListFormat("en");

export function summarizeTools(steps: ToolStep[]) {
  const counts = new Map<Kind, number>();
  const files = { edit: new Set<string>(), read: new Set<string>() };
  for (const step of steps) {
    const kind = toolKind(step);
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
    if (kind === "edit" && step.changes?.length)
      for (const change of step.changes) files.edit.add(change.path);
    else if (kind === "edit" || kind === "read") files[kind].add(step.detail || step.id);
  }
  // Keep first-use order. What changed something matters most, and generic tools the least.
  const rank = (kind: Kind) => (kind === "command" || kind === "edit" ? 0 : kind === "tool" ? 2 : 1);
  const primary = [...counts.keys()].sort((a, b) => rank(a) - rank(b)).slice(0, 2);
  const parts: string[] = [];
  let others = 0;
  function add(kind: Kind | "other", count: number) {
    parts.push(formats[kind][count === 1 ? 0 : 1].replace("#", String(count)));
  }
  for (const [kind, count] of counts) {
    if (!primary.includes(kind)) others += count;
    else add(kind, kind === "edit" || kind === "read" ? files[kind].size : count);
  }
  if (others) add("other", others);
  const text = list.format(parts);
  return {
    icon: counts.size === 1 ? primary[0] : "mixed",
    text: text.charAt(0).toUpperCase() + text.slice(1),
  } as const;
}
