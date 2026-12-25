const entities: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};
const decode = (text: string) =>
  text.replace(/&(?:#x([\da-f]{1,6})|#(\d{1,7})|([a-z]+));/gi, (whole, hex, decimal, name) => {
    if (name) return entities[name.toLowerCase()] ?? whole;
    const code = parseInt(hex ?? decimal, hex ? 16 : 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });
/** Whether `htmlToMarkdown` keeps all that the HTML shows, so that an edit loses nothing. */
export const keepsAsMarkdown = (html: string) =>
  !/data-vss-mention|\sstyle=["'][^"']*(?:color|background|text-decoration|font-weight|font-style)/i.test(
    html,
  ) &&
  [...html.matchAll(/<\/?([a-z][a-z\d]*)/gi)].every(([, tag]) =>
    /^(?:p|div|span|br|b|strong|i|em|s|code|pre|a|ul|ol|li|hr|h[1-6])$/i.test(tag),
  );
const marks: Record<string, string> = { b: "**", strong: "**", i: "_", em: "_", code: "`", s: "~~" };

/**
 * Azure DevOps keeps older work item text as HTML, which the page does not show. This turns what
 * its editor writes into Markdown. `image` stands for a picture, which only Azure can open.
 */
export function htmlToMarkdown(html: string, image: string) {
  if (!/<[a-z/]/i.test(html)) return decode(html).trim();
  const tokens = html.matchAll(
    /<!--[^]*?-->|<(\/?)([a-z][a-z\d]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>|[^<]+|</gi,
  );
  const lists: number[] = [];
  const links: string[] = [];
  let out = "";
  let pre = false;
  const lines = (count: number) => {
    out = out.replace(/[ \t]+$/, "");
    if (out) while (!out.endsWith("\n".repeat(count))) out += "\n";
  };
  for (const [whole, end, tag, attributes] of tokens) {
    const name = tag?.toLowerCase();
    if (!name) {
      if (whole.startsWith("<!--")) continue;
      const text = decode(pre ? whole : whole.replace(/\s+/g, " "));
      out += !pre && /(^|\s)$/.test(out) ? text.trimStart() : text;
    } else if (name === "br") out += pre ? "\n" : "  \n";
    else if (name === "img") out += (/\S$/.test(out) ? " " : "") + image;
    else if (name === "hr") {
      lines(2);
      out += "---\n\n";
    } else if (name === "pre") {
      lines(end ? 1 : 2);
      out += end ? "```\n\n" : "```\n";
      pre = !end;
    } else if (pre) continue;
    else if (name === "ul" || name === "ol") {
      if (end) lists.pop();
      else lists.push(name === "ol" ? 1 : 0);
      lines(lists.length > (end ? 0 : 1) ? 1 : 2);
    } else if (name === "li") {
      lines(1);
      const depth = Math.max(0, lists.length - 1);
      if (!end) out += "   ".repeat(depth) + (lists[depth] ? lists[depth]++ + ". " : "- ");
    } else if (/^h[1-6]$/.test(name)) {
      lines(2);
      if (!end) out += "#".repeat(Number(name[1])) + " ";
    } else if (/^(p|div|blockquote|table)$/.test(name)) lines(lists.length ? 1 : 2);
    else if (name === "tr") lines(1);
    else if (/^t[dh]$/.test(name)) out += end ? " | " : "";
    else if (name === "a") {
      if (end) out += links.pop() ?? "";
      else {
        const target = decode(
          /\shref=(?:"([^"]*)"|'([^']*)')/i.exec(attributes)?.slice(1).join("") ?? "",
        );
        const open = /^(https?|mailto):[^\s<>]+$/i.test(target);
        if (open) out += "[";
        links.push(open ? `](<${target}>)` : "");
      }
    } else if (marks[name]) out += marks[name];
  }
  return out
    .replace(/\*\*\*\*|(?<!`)``(?!`)/g, "")
    .replace(/[ \t]+$/gm, (end) => (end === "  " ? end : ""))
    .replace(/[ \t]*\n\s*\n/g, "\n\n")
    .trim();
}
