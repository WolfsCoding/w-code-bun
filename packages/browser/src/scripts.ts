// These functions are sent to the page as text. They must not use anything from outside themselves.
import type { SelectMenu } from "./types";

export function menuAt(x: number, y: number): SelectMenu | null {
  let element = document.elementFromPoint(x, y);
  while (element?.shadowRoot) {
    const inner = element.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === element) break;
    element = inner;
  }
  const select = element?.closest("select");
  if (!select || select.disabled || select.multiple || select.size > 1) return null;
  select.focus();
  Object.assign(globalThis, { wcodeSelect: select });
  const { left, top, width, height } = select.getBoundingClientRect();
  return {
    x: left,
    y: top,
    width,
    height,
    value: select.selectedIndex,
    options: [...select.options].slice(0, 1000).map((option) => ({
      label: option.label.slice(0, 200),
      disabled: option.disabled || !!option.closest("optgroup")?.disabled,
    })),
  };
}

export function chooseOption(index: number) {
  const select = (globalThis as { wcodeSelect?: HTMLSelectElement }).wcodeSelect;
  if (!select?.isConnected || select.selectedIndex === index || !select.options[index]) return;
  select.selectedIndex = index;
  select.dispatchEvent(new Event("input", { bubbles: true }));
  select.dispatchEvent(new Event("change", { bubbles: true }));
}

export function cursorAt(x: number, y: number) {
  const element = document.elementFromPoint(x, y);
  if (!element) return "default";
  const { cursor, userSelect } = getComputedStyle(element);
  if (cursor !== "auto") return cursor;
  if (element.matches("input:not([type=button],[type=submit],[type=checkbox],[type=radio]),textarea"))
    return "text";
  const range = userSelect === "none" ? null : document.caretRangeFromPoint(x, y);
  if (range?.startContainer.nodeType !== Node.TEXT_NODE) return "default";
  range.selectNodeContents(range.startContainer);
  return [...range.getClientRects()].some(
    (box) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom,
  )
    ? "text"
    : "default";
}

/** Only show shortcut labels when the focused field can be identified as non-sensitive. */
export function canShowKeys() {
  let field = document.activeElement;
  while (field?.shadowRoot?.activeElement) field = field.shadowRoot.activeElement;
  if (!field || field.localName.includes("-") || field.matches("iframe,frame,object,embed"))
    return false;
  if (field instanceof HTMLInputElement && field.type === "password") return false;
  if (/password|one-time-code/i.test(field.getAttribute("autocomplete") ?? "")) return false;
  return getComputedStyle(field).getPropertyValue("-webkit-text-security") === "none";
}

export function selectedText() {
  const field = document.activeElement;
  if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
    if (field.type === "password" || field.selectionStart === null) return "";
    return field.value.slice(field.selectionStart, field.selectionEnd ?? undefined);
  }
  return String(getSelection());
}

export function describeElement(this: Element) {
  const root = this.getRootNode() as Document | ShadowRoot;
  const unique = (selector: string) => root.querySelectorAll(selector).length === 1;
  function step(element: Element) {
    const tag = element.localName;
    for (const name of ["data-testid", "data-test", "id", "name", "aria-label"]) {
      const value = element.getAttribute(name);
      if (!value || value.length > 80) continue;
      const selector =
        name === "id" ? "#" + CSS.escape(value) : `${tag}[${name}=${JSON.stringify(value)}]`;
      if (unique(selector)) return { selector, done: true };
    }
    const classes = [...element.classList].slice(0, 3).map((name) => "." + CSS.escape(name));
    if (classes.length && unique(tag + classes.join("")))
      return { selector: tag + classes.join(""), done: true };
    const same = [...(element.parentElement?.children ?? [])].filter((x) => x.localName === tag);
    const nth = same.length > 1 ? `:nth-of-type(${same.indexOf(element) + 1})` : "";
    return { selector: tag + nth, done: false };
  }
  const path: string[] = [];
  for (let element: Element | null = this; element; element = element.parentElement) {
    const { selector, done } = step(element);
    path.unshift(selector);
    if (done || unique(path.join(" > "))) break;
  }
  const copy = this.cloneNode(true) as Element;
  // What was typed into the page stays out of the message.
  for (const field of [copy, ...copy.querySelectorAll("input,textarea")])
    if (field.matches("input,textarea")) field.removeAttribute("value");
  for (const child of copy.querySelectorAll("script,style")) child.remove();
  const { x, y, width, height } = this.getBoundingClientRect();
  return {
    selector: path.join(" > "),
    tag: this.localName,
    text: ((this as HTMLElement).innerText ?? "").trim().slice(0, 500),
    html: copy.outerHTML.slice(0, 2000),
    box: { x, y, width, height },
  };
}

/** Development builds of React, Vue, Svelte and Astro know which file drew an element. */
export function sourceOf(this: any): { source?: string; components: string[] } {
  const components: string[] = [];
  let source: string | undefined;
  const astro = this.closest?.("[data-astro-source-file]");
  const svelte = this.__svelte_meta?.loc;
  if (svelte) source = `${svelte.file}:${svelte.line}`;
  else if (astro)
    source = `${astro.getAttribute("data-astro-source-file")}:${astro.getAttribute("data-astro-source-loc") ?? ""}`;
  const key = Object.keys(this).find((name) => /^__react(Fiber|InternalInstance)\$/.test(name));
  for (let fiber = key && this[key], depth = 0; fiber && depth < 60; fiber = fiber.return, depth++) {
    const { type } = fiber;
    const name = typeof type === "function" ? type.displayName || type.name : undefined;
    if (name && components.length < 6) components.push(name);
    if (source) continue;
    const old = fiber._debugSource;
    if (old) source = `${old.fileName}:${old.lineNumber}`;
    else {
      const stack = String(fiber._debugStack?.stack ?? "");
      const line = stack
        .split("\n")
        .slice(1)
        .find((x) => /:\d+:\d+/.test(x) && !/node_modules|react-stack|jsx-dev-runtime/.test(x));
      const place = line && /(https?:\/\/[^\s)]+|[\w./\\-]+):(\d+):\d+/.exec(line);
      if (place)
        source = `${place[1].replace(/^https?:\/\/[^/]+\//, "").replace(/\?.*$/, "")}:${place[2]}`;
    }
  }
  for (let vue = this.__vueParentComponent, depth = 0; vue && depth < 60; vue = vue.parent, depth++) {
    const file = vue.type?.__file;
    if (file) source ??= file;
    const name = vue.type?.name || vue.type?.__name;
    if (name && components.length < 6) components.push(name);
  }
  return { source, components };
}

/** Runs in every document, in a world the page cannot reach. `wcodeTitle` exists only there. */
export function watchTitle() {
  if (window !== top) return;
  const { wcodeTitle } = globalThis as unknown as { wcodeTitle: (title: string) => void };
  const report = () => wcodeTitle(document.title.slice(0, 300));
  addEventListener("pageshow", report);
  document.addEventListener("DOMContentLoaded", () => {
    report();
    if (document.head)
      new MutationObserver(report).observe(document.head, {
        subtree: true,
        childList: true,
        characterData: true,
      });
  });
}
