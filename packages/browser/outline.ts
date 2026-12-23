type AxValue = { value?: unknown };
/** A node of Chromium's accessibility tree, which is what a screen reader gets of the page. */
export type AxNode = {
  nodeId: string;
  parentId?: string;
  childIds?: string[];
  ignored?: boolean;
  role?: AxValue;
  name?: AxValue;
  value?: AxValue;
  properties?: { name: string; value: AxValue }[];
  backendDOMNodeId?: number;
};
const limit = 20_000;
const actionable = new Set(
  "button checkbox combobox link listbox menuitem menuitemcheckbox menuitemradio option radio searchbox slider spinbutton switch tab textbox treeitem DateTime ColorWell PopUpButton Date InputTime".split(
    " ",
  ),
);
const silent = new Set(
  "none generic InlineTextBox LineBreak LayoutTable LayoutTableRow LayoutTableCell paragraph".split(" "),
);
const flags = ["disabled", "checked", "pressed", "selected", "expanded", "focused", "required"];

/** The page as indented lines. What can be used has a reference in brackets. */
export function outline(nodes: AxNode[], reference: (id: number) => string) {
  const byId = new Map(nodes.map((node) => [node.nodeId, node]));
  const lines: string[] = [];
  let length = 0;
  let cut = false;
  const words = (value: unknown, max = 300) =>
    String(value ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, max);
  function visit(node: AxNode, depth: number, above: string) {
    if (cut) return;
    const role = words(node.role?.value, 40);
    const name = words(node.name?.value);
    let next = depth;
    if (!node.ignored && role === "StaticText") {
      if (name && !above.includes(name)) add(depth, "text " + JSON.stringify(name));
      return;
    }
    if (!node.ignored && role && !silent.has(role)) {
      const usable = actionable.has(role) && node.backendDOMNodeId !== undefined;
      const value = words(node.value?.value);
      const set = (node.properties ?? []).flatMap(({ name, value }) => {
        const on = value.value;
        if (!flags.includes(name) || on === false || on === "false") return [];
        return [on === true || on === "true" ? name : `${name}=${words(on, 20)}`];
      });
      add(
        depth,
        [
          role,
          ...(name ? [JSON.stringify(name)] : []),
          ...(value && value !== name ? ["value=" + JSON.stringify(value)] : []),
          ...set,
          ...(usable ? [`[${reference(node.backendDOMNodeId!)}]`] : []),
        ].join(" "),
      );
      next++;
    }
    for (const id of node.childIds ?? []) {
      const child = byId.get(id);
      if (child) visit(child, next, name || above);
    }
  }
  function add(depth: number, line: string) {
    const text = "  ".repeat(Math.min(depth, 20)) + line;
    length += text.length + 1;
    if (length > limit) cut = true;
    else lines.push(text);
  }
  const root = nodes.find((node) => !node.parentId);
  if (root) visit(root, 0, "");
  if (cut) lines.push("… The page is longer than this. Scroll or open a more specific page.");
  return lines.join("\n");
}
