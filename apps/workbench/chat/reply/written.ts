import type { Parents, PhrasingContent, RootContent } from "mdast";

const lines = (value: string): PhrasingContent[] =>
  value
    .split(/\r?\n/)
    .flatMap((line, i): PhrasingContent[] => [
      ...(i ? [{ type: "break" as const }] : []),
      ...(line ? [{ type: "text" as const, value: line }] : []),
    ]);

const holdsBlocks = new Set(["root", "blockquote", "listItem", "footnoteDefinition"]);

/** Reads Markdown the way someone types it: each line break counts, and HTML is text. */
export function remarkWritten() {
  return function walk(parent: Parents) {
    parent.children = parent.children.flatMap((node): RootContent[] => {
      if (node.type === "text") return lines(node.value);
      if (node.type === "html")
        return holdsBlocks.has(parent.type)
          ? [{ type: "paragraph", children: lines(node.value) }]
          : lines(node.value);
      if ("children" in node) walk(node);
      return [node];
    }) as typeof parent.children;
  };
}
