import type { IBufferRange, ILink, Terminal } from "@xterm/xterm";
import { callIn } from "../app/api";
import { findLinks, groupLinks, promptFolder } from "./links";

export type OpenFile = (path: string, line?: number, column?: number) => void;

const mac = navigator.platform.startsWith("Mac");
const hint = (mac ? "⌘" : "Ctrl") + "+click to open";
// A click also selects and places the cursor in programs, so a link takes a modifier.
const activates = (e: MouseEvent) => (mac ? e.metaKey : e.ctrlKey);

function openUrl(url: string, event: MouseEvent) {
  const link = document.createElement("a");
  Object.assign(link, { href: url, target: "_blank", rel: "noopener noreferrer" });
  // Route the link through the same workbench handler as links in chat.
  link.hidden = true;
  document.body.append(link);
  link.dispatchEvent(
    new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
    }),
  );
  link.remove();
}

/** The most rows of one wrapped line that are read, on either side of the pointer. */
const reach = 20;
/** The wrapped line around a row, with the cell each character is in. */
function lineAt(term: Terminal, row: number) {
  const buffer = term.buffer.active;
  let first = row;
  while (first > row - reach && buffer.getLine(first)?.isWrapped) first--;
  let text = "";
  const cells: { x: number; y: number }[] = [];
  for (let y = first; y <= row + reach; y++) {
    const line = buffer.getLine(y);
    if (!line || (y > first && !line.isWrapped)) break;
    const wraps = !!buffer.getLine(y + 1)?.isWrapped;
    const width = wraps ? line.length : line.translateToString(true).length && line.length;
    for (let x = 0; x < width; x++) {
      const cell = line.getCell(x);
      if (!cell?.getWidth()) continue;
      const chars = cell.getChars() || " ";
      text += chars;
      for (let i = 0; i < chars.length; i++) cells.push({ x: x + 1, y: y + 1 });
    }
  }
  return { text: text.trimEnd(), cells };
}
/** The folder the shell was in when it printed a row, as far as its prompt tells. */
function folderAt(term: Terminal, row: number, root: string) {
  const buffer = term.buffer.active;
  for (let y = row; y >= 0 && y > row - 1000; y--) {
    const line = buffer.getLine(y);
    if (!line || line.isWrapped) continue;
    let text = line.translateToString();
    for (let next = y + 1; next <= y + reach && buffer.getLine(next)?.isWrapped; next++)
      text += buffer.getLine(next)!.translateToString();
    const folder = promptFolder(text, root);
    if (folder) return folder;
  }
}

/** Makes web addresses and the files of the workspace at `root` clickable. */
export function addLinks(term: Terminal, root: string, open: OpenFile) {
  const element = term.element!;
  const hover = () => (element.title = hint);
  const leave = () => element.removeAttribute("title");
  const locate = (texts: string[], row: number) => {
    const folder = folderAt(term, row, root);
    return callIn(root, "locateFiles", texts, folder ? [folder] : []);
  };
  term.registerLinkProvider({
    provideLinks(y, done) {
      const { text, cells } = lineAt(term, y - 1);
      const found = findLinks(text, root).slice(0, 100);
      const range = (start: number, end: number) => ({ start: cells[start], end: cells[end - 1] });
      // xterm forgets an answer that comes after the pointer moved on. So it gets a link for each
      // place that may hold one, which shows once the host has found the file.
      const places = groupLinks(found).map((group) => {
        const [first] = group;
        const shown = "url" in first;
        let hovered = false;
        let run: ((event: MouseEvent) => void) | undefined = shown
          ? (event) => openUrl(first.url, event)
          : undefined;
        const link: ILink = {
          text: text.slice(first.start, first.end),
          range: range(
            Math.min(...group.map((item) => item.start)),
            Math.max(...group.map((item) => item.end)),
          ),
          decorations: { underline: shown, pointerCursor: shown },
          activate: (event) => void ((shown || activates(event)) && run?.(event)),
          hover() {
            hovered = true;
            if (run && !shown) hover();
          },
          leave() {
            hovered = false;
            leave();
          },
        };
        function settle(files: Map<string, string | null>) {
          for (const item of group) {
            const file = "path" in item && files.get(item.path);
            if (!file) continue;
            run = () => open(file, item.line, item.column);
            link.range = range(item.start, item.end);
            const marks = { underline: true, pointerCursor: true };
            // xterm redraws the link under the pointer when its own object changes, and reads
            // the object of any other link when the pointer gets there.
            if (hovered) {
              Object.assign(link.decorations!, marks);
              hover();
            } else link.decorations = marks;
            return;
          }
        }
        return { link, settle: shown ? undefined : settle };
      });
      done(places.length ? places.map(({ link }) => link) : undefined);
      const paths = [...new Set(found.flatMap((link) => ("path" in link ? [link.path] : [])))];
      if (paths.length)
        locate(paths, y - 1).then(
          (located) => {
            const files = new Map(located.map((file, i) => [paths[i], file]));
            for (const { settle } of places) settle?.(files);
          },
          () => {},
        );
    },
  });
  // Links a program marks itself, with OSC 8.
  term.options.linkHandler = {
    allowNonHttpProtocols: true,
    async activate(event: MouseEvent, uri: string, range: IBufferRange) {
      if (!URL.canParse(uri)) return;
      const url = new URL(uri);
      if (url.protocol === "http:" || url.protocol === "https:") return openUrl(url.href, event);
      if (url.protocol !== "file:" || !activates(event)) return;
      const path = decodeURIComponent(url.pathname).replace(/^\/(?=[A-Za-z]:)/, "");
      const [, line, column] = /^#L?(\d+)(?:C(\d+))?/.exec(url.hash) ?? [];
      const [file] = await locate([path], range.start.y - 1).catch(() => []);
      if (file) open(file, line ? Number(line) : undefined, column ? Number(column) : undefined);
    },
    hover,
    leave,
  };
}
