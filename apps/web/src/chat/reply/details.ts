import type { Paragraph, Parents, PhrasingContent, Root, RootContent } from "mdast";
import type { Processor } from "unified";

const tags = /(<\/?(?:details|summary)\b[^>]*>)/i;
const nests = new Set(["blockquote", "list", "listItem", "footnoteDefinition"]);

type Section = { name: "details" | "summary"; children: RootContent[] };

/** An element that Markdown has no word for, under the name of one that holds the same content. */
const element = (name: Section["name"], children: RootContent[], open = false) =>
  ({
    // A blockquote gets line breaks between its children, which a title must not have.
    type: name === "details" ? "blockquote" : "paragraph",
    data: { hName: name, hProperties: open ? { open } : {} },
    children,
  }) as RootContent;

/**
 * Turns the `<details>` and `<summary>` tags of a reply into sections that fold. What is between
 * them is Markdown, also where no blank line sets it apart. A section still streaming in ends with
 * the text. Every other tag stays out.
 */
export function remarkDetails(this: Processor) {
  /** Reads a part of an HTML block, with positions as in the whole text. */
  const read = (text: string, offset: number) => {
    const move = (node: Root | RootContent) => {
      for (const point of [node.position?.start, node.position?.end])
        if (point?.offset !== undefined) point.offset += offset;
      if ("children" in node) node.children.forEach(move);
    };
    const root = this.parse(text) as Root;
    move(root);
    return root.children;
  };
  /** A title is one line of text. The word before it keeps "1. Setup" from starting a list. */
  const readTitle = (text: string) => {
    const [line] = (this.parse("x " + text.replace(/\s+/g, " ").trim()) as Root).children;
    const { children } = line as Paragraph;
    const [first] = children;
    if (first.type === "text") first.value = first.value.replace(/^x ?/, "");
    return children;
  };

  function fold(parent: Parents) {
    const result: RootContent[] = [];
    const open: Section[] = [];
    const all: Section[] = [];
    const into = () => open.at(-1)?.children ?? result;
    const close = (name: string) => {
      const at = open.findLastIndex((section) => section.name === name);
      if (at >= 0) open.length = at;
    };
    function takeTag(tag: string) {
      const name = /summary/i.test(tag.slice(0, 9)) ? "summary" : "details";
      if (tag.startsWith("</")) return close(name);
      const inside = open.at(-1)?.name;
      if (inside === "summary" || (name === "summary" && !inside)) return;
      const section: Section = { name, children: [] };
      into().push(element(name, section.children, /\sopen\b/i.test(tag)));
      open.push(section);
      all.push(section);
    }
    for (const node of parent.children as RootContent[]) {
      if (node.type === "html" && tags.test(node.value)) {
        let offset = node.position?.start.offset ?? 0;
        for (const part of node.value.split(tags)) {
          if (tags.test(part)) takeTag(part);
          else if (part.trim())
            into().push(...(open.at(-1)?.name === "summary" ? readTitle(part) : read(part, offset)));
          offset += part.length;
        }
        continue;
      }
      if (nests.has(node.type)) fold(node as Parents);
      into().push(node);
      // Right after a line of text the end tag belongs to its paragraph.
      if (
        node.type === "paragraph" &&
        node.children.some((child) => child.type === "html" && /^<\/details/i.test(child.value))
      )
        close("details");
    }
    for (const { name, children } of all)
      if (name === "details" && !children.some((child) => child.data?.hName === "summary"))
        children.unshift(element("summary", [{ type: "text", value: "Details" } as PhrasingContent]));
    parent.children = result as typeof parent.children;
  }
  return fold;
}
