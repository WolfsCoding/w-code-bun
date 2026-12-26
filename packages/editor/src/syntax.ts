import { hasColors, highlight } from "./highlight";
import { languageOf } from "./languages";

export type Token = { start: number; end: number; kind: string };
const keywords = new Set(
  "abstract as async await break case catch class const continue debugger declare default delete do else enum export extends finally for from function get if implements import in instanceof interface keyof let namespace new of override private protected public readonly return satisfies set static switch throw try type typeof var void while with yield def elif except pass lambda not and or is raise fn pub mut impl use match struct trait mod package func go defer range select map chan".split(
    " ",
  ),
);
const flow = new Set(
  "import export from if else return for while switch case break continue try catch finally throw await yield".split(
    " ",
  ),
);
const types = new Set(
  "number boolean string any unknown never bigint object symbol true false this null undefined super NaN Infinity True False None int float bool str".split(
    " ",
  ),
);
const lexeme =
  /\/\/.*|\/\*|#|["'\x60]|[a-zA-Z_$][\w$]*|(?:0[xob][\da-fA-F_]+|\d[\d_]*(?:\.\d+)?(?:e[+-]?\d+)?)n?|[()[\]{}]|=>|[=!?&|+*%<>:-]+/g;
const closer: Record<string, string> = { "(": ")", "[": "]", "{": "}" };

/** Paint the first screen before parsing the rest of a large, newly opened file.
 * A separate key keeps this provisional tree out of incremental edits. */
export function openingSyntax(text: string, path: string, starts: number[]) {
  if (text.length < 32_000 || text.length > 400_000 || !starts[80] || starts[80] > 16_000) return;
  const language = languageOf(path);
  if (!language?.parser || hasColors(path, text, language)) return;
  return highlight(
    text.slice(0, starts[80]),
    "\0opening",
    starts.slice(0, 81),
    language,
    language.parser,
  );
}

export function syntax(text: string, path: string, starts: number[]) {
  const rows: Token[][] = [];
  const pairs = new Map<number, number>();
  const stack: { at: number; close: string }[] = [];
  const hash = /\.(py|rb|sh|ya?ml|toml|ps1)$/i.test(path);
  const markup = /\.(html?|svg|xml|[jt]sx)$/i.test(path);
  const json = /\.jsonc?$/i.test(path);
  const markdown = /\.mdx?$/i.test(path);
  if (text.length > 400_000 || /\.(txt|log|csv)$/i.test(path)) return { rows, pairs };
  const language = languageOf(path);
  if (language?.parser) return highlight(text, path, starts, language, language.parser);
  const parameters = new Set<string>();
  let until = "";
  for (let i = 0; i < starts.length; i++) {
    const offset = starts[i];
    const line = text.slice(offset, (starts[i + 1] ?? text.length + 1) - 1);
    const tokens: Token[] = [];
    rows.push(tokens);
    if (markdown) {
      if (/^#{1,6}\s/.test(line))
        tokens.push({ start: offset, end: offset + line.length, kind: "type" });
      continue;
    }
    let previous = "";
    lexeme.lastIndex = 0;
    while (lexeme.lastIndex < line.length) {
      const match = until ? null : lexeme.exec(line);
      if (!until && !match) break;
      const start = match?.index ?? 0;
      const word = match?.[0] ?? "";
      let kind = "";
      if (until || word === "/*" || /^["'\x60]$/.test(word)) {
        const delim = until || (word === "/*" ? "*/" : word);
        let pos = lexeme.lastIndex;
        until = "";
        while (pos < line.length && !line.startsWith(delim, pos)) {
          pos += line[pos] === "\\" && delim !== "*/" ? 2 : 1;
        }
        if (pos >= line.length && (delim === "*/" || delim === "\x60")) until = delim;
        lexeme.lastIndex = Math.min(line.length, pos + delim.length);
        kind =
          delim === "*/"
            ? "comment"
            : json && /^\s*:/.test(line.slice(lexeme.lastIndex))
              ? "tag"
              : "string";
      } else if (word.startsWith("//") || (hash && word === "#")) {
        lexeme.lastIndex = line.length;
        kind = "comment";
      } else if (word === "#") continue;
      else if (Object.hasOwn(closer, word)) {
        kind = "bracket" + (stack.length % 3);
        stack.push({ at: offset + start, close: closer[word] });
      } else if (/^[)\]}]$/.test(word)) {
        if (stack.at(-1)?.close === word) {
          const open = stack.pop()!.at;
          pairs.set(open, offset + start);
          pairs.set(offset + start, open);
          kind = "bracket" + (stack.length % 3);
        } else kind = "keyword";
      } else if (flow.has(word) || (word === "type" && previous === "import")) kind = "flow";
      else if (/^(string|number|boolean|any|unknown|never|object|symbol)$/.test(word)) kind = "named";
      else if (/^\d/.test(word)) kind = "numeric";
      else if (types.has(word)) kind = "type";
      else if (keywords.has(word) || word === "=>") kind = "keyword";
      else if (/^[=!?&|+*%<>:-]/.test(word)) kind = "operator";
      else if (markup && /<\/?$/.test(line.slice(0, start))) kind = "tag";
      else if (
        previous === "function" ||
        previous === "def" ||
        /^\s*\(/.test(line.slice(lexeme.lastIndex))
      )
        kind = "function";
      else if (/^[A-Z]/.test(word) && !line.startsWith("import")) kind = "named";
      else if (
        /^[\w$]/.test(word) &&
        (parameters.has(word) ||
          /^\s*=>/.test(line.slice(lexeme.lastIndex)) ||
          (stack.at(-1)?.close === ")" && /^\s*:/.test(line.slice(lexeme.lastIndex))))
      ) {
        parameters.add(word);
        kind = "variable";
      } else if (["let", "const", "var"].includes(previous)) kind = "type";
      else if (/^[\w$]/.test(word)) kind = "identifier";
      if (kind) tokens.push({ start: offset + start, end: offset + lexeme.lastIndex, kind });
      previous = word;
    }
  }
  return { rows, pairs };
}
