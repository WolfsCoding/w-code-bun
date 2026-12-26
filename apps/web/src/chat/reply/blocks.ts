// Syntax that ties blocks together: footnotes, link definitions, and HTML that runs past blank lines.
const wholeDocument =
  /\[\^|^[ \t>]*\[[^\]\n]+\]:|^ {0,3}<(?:!--|\?|![A-Z]|!\[CDATA\[|(?:script|pre|style|textarea)\b)/im;
// A number alone may be the start of an item that is still streaming in.
const listItem = /^ {0,3}(?:[-*+]|\d{1,9}(?:[.)]|$))(?:[ \t]|$)/;
const detailsStart = /^\s*<details\b/i;
const detailsEnd = /^\s*<\/details\s*>|<\/details\s*>\s*$/i;
const count = (line: string, tag: RegExp) => line.match(tag)?.length ?? 0;
const opener = /^([ \t]*(?:(?:[-*+]|\d{1,9}[.)]|>)[ \t]*)*)(`{3,}(?!.*`)|~{3,}|\$\$|\\\[)(.*)$/;

function closes(line: string, fence: { mark: string; indent: number }) {
  if (fence.mark === "\\[") return line.includes("\\]");
  const text = line.replace(/^[ \t>]*/, "");
  if (line.length - text.length > fence.indent + 3) return false;
  const mark = /^(`+|~+|\$\$)[ \t]*$/.exec(text)?.[1];
  return !!mark && mark[0] === fence.mark[0] && mark.length >= fence.mark.length;
}

/** The fenced block that starts on a line and goes on below it. */
function opens(line: string) {
  const [, indent, mark, rest] = opener.exec(line) ?? [];
  const oneLine = mark === "$$" ? rest.includes("$$") : mark === "\\[" && rest.includes("\\]");
  return mark && !oneLine ? { mark, indent: indent.length } : undefined;
}

/** Whether the end of a fenced block has streamed in. `column` is where its first line starts. */
export function isClosed(block: string, column: number) {
  const lines = block.trimEnd().split(/\r?\n/);
  const [, , mark, rest] = opener.exec(lines[0]) ?? [];
  if (!mark) return false;
  if (lines.length === 1) return rest.trimEnd().endsWith(mark === "\\[" ? "\\]" : mark);
  return closes(lines.at(-1)!, { mark, indent: column - 1 });
}

/**
 * Cuts Markdown at the blank lines between its top-level blocks. Each piece renders as it would
 * inside the whole text, so only the last one changes while a reply streams in. Where that is not
 * certain, the text stays in one piece.
 */
export function splitBlocks(text: string): string[] {
  if (wholeDocument.test(text)) return [text];
  const blocks: string[] = [];
  let start = 0;
  let at = 0;
  let blank = false;
  let details = 0;
  let fence: ReturnType<typeof opens>;
  for (const raw of text.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (fence) {
      if (closes(line, fence)) fence = undefined;
    } else if (!line.trim()) blank = true;
    else {
      // Indented text and list items can still belong to the block above.
      if (blank && !details && at > start && !/^[ \t]/.test(line) && !listItem.test(line)) {
        blocks.push(text.slice(start, at));
        start = at;
      }
      blank = false;
      if (detailsStart.test(line)) details += count(line, /<details\b/gi);
      if (detailsEnd.test(line)) details = Math.max(0, details - count(line, /<\/details\s*>/gi));
      fence = opens(line);
    }
    at += raw.length + 1;
  }
  blocks.push(text.slice(start));
  return blocks;
}

const heading = /^#{1,6}(?:[ \t]|$)/;
const title = /^ {0,3}(?:#{1,6}(?:[ \t]|$)|\*\*(?:[^*]|\*(?!\*))+\*\*:?$)/;
const startedItem = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\S/;

/**
 * The part of a streaming text that will not change: its whole paragraphs, list items and code
 * blocks. A title waits for what is below it. T3 Code cuts at the same places.
 */
export function finishedText(text: string) {
  let end = 0;
  let at = 0;
  let titled = false;
  let fence: ReturnType<typeof opens>;
  for (const raw of text.split("\n")) {
    const line = raw.trimEnd();
    const next = at + raw.length + 1;
    const whole = next <= text.length;
    if (fence) {
      if (whole && closes(line, fence)) {
        fence = undefined;
        end = next;
      }
    } else {
      if (!titled && (startedItem.test(line) || (whole && heading.test(line)))) end = at;
      if (whole && !line && !titled) end = next;
      if (whole && line) {
        fence = opens(line);
        titled = !fence && title.test(line);
      }
    }
    at = next;
  }
  return text.slice(0, end).trimEnd();
}
