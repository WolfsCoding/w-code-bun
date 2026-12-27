// The lines and items of a thread row follow T3 Code's sidebarRowLayout. See licenses/t3code.txt.
export const rowLines = ["top", "middle", "bottom", "hidden"] as const;
export type RowLine = (typeof rowLines)[number];
export const rowLineNames: Record<RowLine, string> = {
  top: "Top",
  middle: "Middle",
  bottom: "Bottom",
  hidden: "Hidden",
};
/** What a row can show. The ids are saved in the preferences. */
export const rowItems = {
  title: "Thread title",
  projectIcon: "Project icon",
  projectName: "Project name",
  environment: "Environment",
  branch: "Branch",
  terminals: "Open terminals",
  subagents: "Running subagents",
  pullRequest: "Pull request",
  issues: "Linked issues",
  agent: "Provider",
  time: "Time and status",
  spacer: "Space",
} as const;
export type RowItem = keyof typeof rowItems;
/** The items of each line from left to right. Only spacers can repeat. */
export const rowOptions = ["fixed", "wrapTitle", "compactEnvironment", "compactBranch"] as const;
export type RowLayout = Record<RowLine, RowItem[]> &
  Partial<Record<(typeof rowOptions)[number], boolean>>;

export const defaultRowLayout: RowLayout = {
  top: ["projectIcon", "projectName", "spacer", "time"],
  middle: ["title"],
  bottom: ["environment", "spacer", "terminals", "subagents", "pullRequest", "issues", "agent"],
  hidden: ["branch"],
};

const maxSpacers = 6;
const isItem = (value: unknown): value is RowItem =>
  typeof value === "string" && Object.hasOwn(rowItems, value);

export function validRowLayout(value: unknown): value is RowLayout {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const layout = value as Record<string, unknown>;
  if (
    Object.keys(layout).some(
      (key) =>
        !rowLines.some((line) => line === key) &&
        !(rowOptions.some((option) => option === key) && typeof layout[key] === "boolean"),
    )
  )
    return false;
  const placed = rowLines.flatMap((line) => (Array.isArray(layout[line]) ? layout[line] : [null]));
  const items = placed.filter((item) => item !== "spacer");
  return (
    placed.every(isItem) &&
    new Set(items).size === items.length &&
    placed.length - items.length <= maxSpacers &&
    items.includes("title") &&
    !(layout.hidden as unknown[]).some((item) => item === "title" || item === "spacer")
  );
}

/** A saved layout with the items it does not know yet, each on its default line. */
export function completeRowLayout(saved: RowLayout): RowLayout {
  const placed = new Set(rowLines.flatMap((line) => saved[line]));
  const missing = (line: RowLine) =>
    defaultRowLayout[line].filter((item) => item !== "spacer" && !placed.has(item));
  return {
    ...saved,
    top: [...saved.top, ...missing("top")],
    middle: [...saved.middle, ...missing("middle")],
    bottom: [...saved.bottom, ...missing("bottom")],
    hidden: [...saved.hidden, ...missing("hidden")],
  };
}

export type RowPlace = { line: RowLine; index: number };
/**
 * Moves the item at `from` before the one that is at `to` now. The title cannot be hidden, and a
 * spacer that is hidden is gone.
 */
export function moveRowItem(layout: RowLayout, from: RowPlace, to: RowPlace): RowLayout {
  const item = layout[from.line][from.index];
  if (!item || (item === "title" && to.line === "hidden")) return layout;
  const next = { ...layout, [from.line]: layout[from.line].filter((_, i) => i !== from.index) };
  if (item === "spacer" && to.line === "hidden") return next;
  const index = to.index - Number(from.line === to.line && to.index > from.index);
  return { ...next, [to.line]: next[to.line].toSpliced(index, 0, item) };
}

export const canAddSpacer = (layout: RowLayout) =>
  rowLines.flatMap((line) => layout[line]).filter((item) => item === "spacer").length < maxSpacers;

export type ShownLine = Exclude<RowLine, "hidden">;
/**
 * The lines a thread's row draws. A line that has only the provider and space left folds away, and
 * the provider joins the title.
 */
export function shownRowLines(layout: RowLayout, filled: (item: RowItem) => boolean) {
  const lines = (["top", "middle", "bottom"] as const).map((line) => ({ line, items: layout[line] }));
  const folds = ({ line, items }: (typeof lines)[number]) =>
    (!layout.fixed || !items.length) &&
    (line !== "top" || !items.length) &&
    !items.includes("title") &&
    !items.some((item) => item !== "agent" && item !== "spacer" && filled(item));
  const homeless = lines.some((line) => folds(line) && line.items.includes("agent"));
  return lines
    .filter((line) => !folds(line))
    .map(({ line, items }) => ({
      line,
      items: homeless && items.includes("title") ? [...items, "agent" as const] : items,
    }));
}
