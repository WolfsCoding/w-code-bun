/** The file a link in the file at `path` names, from the workspace root. Undefined for the web. */
export function resolveLink(path: string, href: string) {
  const base = "http://workspace/" + path.split("/").map(encodeURIComponent).join("/");
  if (!URL.canParse(href, base)) return;
  const url = new URL(href, base);
  if (url.host !== "workspace" || url.protocol !== "http:") return;
  try {
    const [, line] = /^#L(\d+)/.exec(url.hash) ?? [];
    return {
      path: decodeURIComponent(url.pathname.slice(1)),
      line: line ? Number(line) : undefined,
    };
  } catch {
    return;
  }
}

/** The address of another file of the workspace, given the address of one. */
export function siblingUrl(url: string, path: string) {
  const { origin, pathname } = new URL(url);
  return `${origin}/${pathname.split("/")[1]}/${path.split("/").map(encodeURIComponent).join("/")}`;
}

/** The anchor GitHub gives a heading. `seen` counts the headings with the same text. */
export function slug(text: string, seen: Map<string, number>) {
  const name = text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, "")
    .replaceAll(" ", "-");
  const count = seen.get(name) ?? 0;
  seen.set(name, count + 1);
  return count ? `${name}-${count}` : name;
}

/** Splits the metadata some generators read off the top of a Markdown file. */
export function frontMatter(text: string): { data?: string; body: string } {
  const [all = "", data] = /^\ufeff?---\r?\n([^]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text) ?? [];
  return { data, body: text.slice(all.length) };
}

/** The first part of a long text, up to the end of a paragraph where there is one. */
export function firstPart(text: string, limit: number) {
  if (text.length <= limit) return text;
  const end = text.lastIndexOf("\n\n", limit);
  return text.slice(0, end > limit / 2 ? end : limit);
}
