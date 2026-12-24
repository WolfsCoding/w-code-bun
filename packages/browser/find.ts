import type { Found } from "./types";

/**
 * Marks every place of a text and scrolls to one. It is sent to the page as text, so it must not
 * use anything from outside itself. A step of 0 starts a search near the last one, 1 and -1 go
 * on. Without a query the marks go away. The page's own elements and its selection stay as they are.
 */
export function findText(query: string, step: -1 | 0 | 1): Found {
  type Memory = { sheet?: CSSStyleSheet; at?: { node: Node; offset: number } };
  const memory = ((globalThis as { wcodeFind?: Memory }).wcodeFind ??= {});
  const limit = 1000;
  const all = "wcode-find";
  const current = "wcode-find-current";
  const words = query.trim().split(/\s+/).filter(Boolean);
  CSS.highlights.delete(all);
  CSS.highlights.delete(current);
  if (!words.length) {
    memory.at = undefined;
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((sheet) => sheet !== memory.sheet);
    return { active: 0, total: 0 };
  }
  const pattern = new RegExp(
    words.map((word) => word.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")).join("\\s+"),
    "giu",
  );

  const matches: Range[] = [];
  const roots = new Set<Document | ShadowRoot>();
  /** The box whose lines an element's text is part of, or null for what does not show. */
  const boxes = new Map<Element, Element | null>();
  function boxOf(element: Element): Element | null {
    const known = boxes.get(element);
    if (known !== undefined) return known;
    const { display, visibility } = getComputedStyle(element);
    const parent = element.parentElement;
    const box =
      display === "none" || visibility !== "visible" || element.matches("script,style,noscript")
        ? null
        : parent && (display === "inline" || display === "contents")
          ? boxOf(parent)
          : element;
    boxes.set(element, box);
    return box;
  }
  function search(root: Document | ShadowRoot) {
    let text = "";
    let parts: { node: Node; start: number }[] = [];
    let box: Element | null = null;
    /** Text runs on over inline elements, and ends with the box. */
    function flush() {
      for (const { 0: found, index } of text.matchAll(pattern)) {
        if (matches.length >= limit) break;
        const place = (offset: number) => {
          const part = parts.findLast((part) => part.start <= offset)!;
          return [part.node, offset - part.start] as const;
        };
        const range = document.createRange();
        range.setStart(...place(index));
        const [node, offset] = place(index + found.length - 1);
        range.setEnd(node, offset + 1);
        if (!range.getClientRects().length) continue;
        matches.push(range);
        roots.add(root);
      }
      text = "";
      parts = [];
    }
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node && matches.length < limit; node = walker.nextNode()) {
      if (node instanceof Element) {
        if (node.localName === "br") flush();
        if (node.shadowRoot) {
          flush();
          search(node.shadowRoot);
        }
        continue;
      }
      const parent = node.parentElement;
      const own = parent && boxOf(parent);
      if (parent && !own) continue;
      if (own !== box) flush();
      box = own;
      parts.push({ node, start: text.length });
      text += node.nodeValue;
    }
    flush();
  }
  search(document);
  if (!matches.length) return { active: 0, total: 0 };

  const last = memory.at;
  let index = matches.findIndex(
    (range) => range.startContainer === last?.node && range.startOffset === last.offset,
  );
  if (index >= 0) index = (index + step + matches.length) % matches.length;
  else
    index = Math.max(
      0,
      matches.findIndex((range) => range.getBoundingClientRect().bottom > 0),
    );
  const range = matches[index];
  memory.at = { node: range.startContainer, offset: range.startOffset };

  if (!memory.sheet) {
    memory.sheet = new CSSStyleSheet();
    memory.sheet.replaceSync(
      `::highlight(${all}){background-color:#ffe28a;color:#000}` +
        `::highlight(${current}){background-color:#ff9632;color:#000}`,
    );
  }
  for (const root of roots)
    if (!root.adoptedStyleSheets.includes(memory.sheet)) root.adoptedStyleSheets.push(memory.sheet);
  CSS.highlights.set(all, new Highlight(...matches.filter((match) => match !== range)));
  CSS.highlights.set(current, new Highlight(range));

  let box: Element | null = range.startContainer.parentElement;
  while (box) {
    const whole = box === document.scrollingElement;
    const { overflowX, overflowY } = getComputedStyle(box);
    if (whole || /auto|scroll|hidden/.test(overflowX + overflowY)) {
      const at = range.getBoundingClientRect();
      const view = whole ? new DOMRect(0, 0, innerWidth, innerHeight) : box.getBoundingClientRect();
      const top =
        at.top < view.top || at.bottom > view.bottom ? at.top - (view.top + view.bottom) / 2 : 0;
      const left =
        at.left < view.left || at.right > view.right ? at.left - (view.left + view.right) / 2 : 0;
      if (top || left) box.scrollBy({ top, left, behavior: "instant" });
    }
    const root = box.getRootNode();
    box = box.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
  }
  return { active: index + 1, total: matches.length };
}
