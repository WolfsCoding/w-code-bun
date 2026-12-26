// W Code's default wordWrapBreakBeforeCharacters / wordWrapBreakAfterCharacters.
// Classify the original line, independently of syntax and inline change runs.
const before = new Set("([{‘“〈《「『【〔（［｛｢£¥＄￡￥+＋");
const after = new Set(
  " \t})]?|/&.,;¢°′″‰℃、。｡､￠，．：；？！％・･ゝゞヽヾーァィゥェォッャュョヮヵヶぁぃぅぇぉっゃゅょゎゕゖㇰㇱㇲㇳㇴㇵㇶㇷㇸㇹㇺㇻㇼㇽㇾㇿ々〻ｧｨｩｪｫｬｭｮｯｰ”〉》」』】〕）］｝｣",
);
function group(char: string) {
  if (/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/.test(char)) return "ideograph";
  if (before.has(char)) return "before";
  if (after.has(char)) return "after";
  return "ordinary";
}

// W Code wraps by its own cell count: a surrogate pair or a full-width
// character takes two. Its caret columns count emoji differently.
function width(char: string, column: number, tabSize: number) {
  if (char === "\t") return tabSize - (column % tabSize);
  return char.length === 2 || /[\u2e80-\ud7af\uf900-\ufaff\uff01-\uff5e\uffe0-\uffe6]/.test(char)
    ? 2
    : 1;
}

// Keep punctuation runs together. If the last opportunity would leave too
// much text for the continuation, force a break at the overflowing character.
export function wrapLine(text: string, columns: number, tabSize = 4) {
  let indent = 0;
  for (const char of text) {
    if (char !== " " && char !== "\t") break;
    indent += width(char, indent, tabSize);
  }
  if (indent + 2 > columns) indent = 0;
  const breaks: number[] = [];
  if (!columns || (text.length * 2 <= columns && !text.includes("\t"))) return { indent, breaks };
  let previous: ReturnType<typeof group> = "ordinary";
  let at = 0,
    column = 0,
    limit = columns,
    candidate = 0,
    candidateColumn = 0;
  for (const char of text) {
    const current = group(char);
    if (
      char !== " " &&
      (((previous === "after" || previous === "ideograph") && current !== "after") ||
        ((current === "before" || current === "ideograph") && previous !== "before"))
    ) {
      candidate = at;
      candidateColumn = column;
    }
    const next = column + width(char, column, tabSize);
    if (next > limit && at > 0) {
      const soft = candidate > 0 && next - candidateColumn <= columns - indent;
      breaks.push(soft ? candidate : at);
      limit = (soft ? candidateColumn : column) + columns - indent;
      candidate = 0;
    }
    column = next;
    previous = current;
    at += char.length;
  }
  return { indent, breaks };
}
