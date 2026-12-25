import type { Box, MarkStep, MarkedBox, Marks } from "./types";

type Marked = {
  id: number;
  element: Element;
  /** The element's own style before it was tried out with another. Null had none. */
  css?: string | null;
  changes: Map<string, [before: string, after: string]>;
};
type Memory = { wcodeMarks?: { last: number; list: Marked[] } };

/**
 * One step of marking up a page. It is sent to the page as text, so it uses nothing from outside
 * itself. The page's memory holds the elements until the end. Null means a new page forgot them.
 */
export function markPage(step: MarkStep): Marks | null {
  const memory = globalThis as Memory;
  if (step.do === "start") memory.wcodeMarks ??= { last: 0, list: [] };
  const state = memory.wcodeMarks;
  if (!state) return null;

  const boxOf = (element: Element): Box => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return { x, y, width, height };
  };
  const labelOf = (element: Element) => {
    const [name] = element.classList;
    return (element.localName + (element.id ? "#" + element.id : name ? "." + name : "")).slice(0, 60);
  };
  function elementAt(x: number, y: number) {
    let element = document.elementFromPoint(x, y);
    while (element?.shadowRoot) {
      const inner = element.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === element) break;
      element = inner;
    }
    return element;
  }
  function add(element: Element) {
    if (state!.list.length >= 20 || state!.list.some((mark) => mark.element === element)) return;
    state!.list.push({ id: ++state!.last, element, changes: new Map() });
  }
  function drop(marks: Marked[]) {
    for (const { element, css } of marks) {
      if (css === undefined) continue;
      if (css === null) element.removeAttribute("style");
      else (element as HTMLElement).style.cssText = css;
    }
    state!.list = state!.list.filter((mark) => !marks.includes(mark));
  }
  function restyle(mark: Marked, property: string, value: string) {
    const { style } = mark.element as HTMLElement;
    if (!style) return;
    if (mark.css === undefined) mark.css = mark.element.hasAttribute("style") ? style.cssText : null;
    const before =
      mark.changes.get(property)?.[0] ??
      getComputedStyle(mark.element).getPropertyValue(property).trim();
    style.setProperty(property, value, "important");
    if (value === before) mark.changes.delete(property);
    else mark.changes.set(property, [before, value]);
  }

  let hover: MarkedBox | undefined;
  let region: Box | undefined;
  switch (step.do) {
    case "look": {
      const element = step.at && elementAt(step.at.x, step.at.y);
      if (element) hover = { ...boxOf(element), id: 0, label: labelOf(element), changes: [] };
      break;
    }
    case "toggle": {
      const element = elementAt(step.x, step.y);
      if (!element) break;
      const marked = state.list.filter((mark) => mark.element === element);
      drop(marked.length || step.more ? marked : state.list);
      if (!marked.length) add(element);
      break;
    }
    case "area": {
      const { x, y, width, height } = step.area;
      const inside = [...document.querySelectorAll("body *")]
        .filter((element) => !element.children.length || element.matches("button,a,[role=button]"))
        .map((element) => ({ element, box: boxOf(element) }))
        .filter(({ box }) => {
          const across = box.x + box.width / 2 - x;
          const down = box.y + box.height / 2 - y;
          if (box.width < 2 || box.height < 2) return false;
          return across >= 0 && across <= width && down >= 0 && down <= height;
        })
        .sort((a, b) => a.box.width * a.box.height - b.box.width * b.box.height);
      for (const { element } of inside) add(element);
      if (!inside.length) region = step.area;
      break;
    }
    case "drop":
      drop(state.list.filter((mark) => mark.id === step.id));
      break;
    case "style": {
      const { property, value } = step;
      if (!CSS.supports(property, value)) break;
      for (const mark of state.list) {
        // A width alone shows nothing on an element without a border.
        if (property === "border-width" && getComputedStyle(mark.element).borderStyle === "none")
          restyle(mark, "border-style", "solid");
        restyle(mark, property, value);
      }
      break;
    }
    case "end":
      drop(state.list);
      delete memory.wcodeMarks;
      return null;
  }
  const first = state.list[0] && getComputedStyle(state.list[0].element);
  return {
    marks: state.list.map(({ id, element, changes }) => ({
      ...boxOf(element),
      id,
      label: labelOf(element),
      changes: [...changes].map(([name, [before, after]]) => `${name}: ${before} → ${after}`),
    })),
    hover,
    region,
    styles:
      first &&
      Object.fromEntries(
        [
          "font-family",
          "font-size",
          "font-weight",
          "line-height",
          "color",
          "background-color",
          "opacity",
          "border-radius",
          "border-color",
          "border-width",
          "width",
          "height",
          "padding",
          "margin",
          "gap",
        ].map((name) => [name, first.getPropertyValue(name)]),
      ),
  };
}

export const markedElement = (id: number) =>
  (globalThis as Memory).wcodeMarks?.list.find((mark) => mark.id === id)?.element;
