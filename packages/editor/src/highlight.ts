import { TreeFragment, type Parser, type Tree } from "@lezer/common";
import { highlightTree, tags as t, type Tag } from "@lezer/highlight";
import type { Language } from "./languages";
import type { Token } from "./syntax";

// "name", "member", "parameter" and "bracket" still depend on the text around them.
const kinds = new Map<Tag, string>([
  [t.comment, "comment"],
  [t.keyword, "keyword"],
  [t.controlKeyword, "flow"],
  [t.moduleKeyword, "flow"],
  [t.self, "type"],
  [t.null, "type"],
  [t.atom, "type"],
  [t.bool, "type"],
  [t.unit, "numeric"],
  [t.number, "numeric"],
  [t.color, "numeric"],
  [t.literal, "string"],
  [t.operator, "operator"],
  [t.punctuation, "operator"],
  [t.derefOperator, ""],
  [t.separator, ""],
  [t.function(t.punctuation), "keyword"],
  [t.paren, "bracket"],
  [t.squareBracket, "bracket"],
  [t.brace, "bracket"],
  [t.name, "identifier"],
  [t.variableName, "name"],
  [t.local(t.variableName), "parameter"],
  [t.definition(t.variableName), "identifier"],
  [t.constant(t.definition(t.variableName)), "type"],
  [t.definition(t.propertyName), "member"],
  [t.function(t.variableName), "function"],
  [t.function(t.definition(t.variableName)), "function"],
  [t.function(t.propertyName), "function"],
  [t.function(t.definition(t.propertyName)), "function"],
  [t.macroName, "function"],
  [t.annotation, "function"],
  [t.typeName, "named"],
  [t.className, "named"],
  [t.namespace, "named"],
  [t.tagName, "tag"],
  [t.documentMeta, "tag"],
  [t.processingInstruction, "tag"],
  [t.attributeName, "type"],
  [t.heading, "type"],
]);
const styled = new WeakMap<readonly Tag[], string>();
const highlighter = {
  style(tags: readonly Tag[]) {
    let kind = styled.get(tags);
    if (kind === undefined) {
      const known = tags.flatMap((tag) => tag.set).find((tag) => kinds.has(tag));
      styled.set(tags, (kind = (known && kinds.get(known)) || ""));
    }
    return kind || null;
  },
};

type Parse = {
  parser: Parser;
  text: string;
  tree: Tree;
  from: number;
  language?: string;
  colors?: { rows: Token[][]; pairs: Map<number, number> };
};
const parses = new Map<string, Parse>();
// Bound retained token arrays as well as file count, including very dense JSON.
const maxCachedText = 600_000;

export function hasColors(path: string, text: string, language: Language) {
  const last = parses.get(path);
  return (
    last?.text === text &&
    last.parser === language.parser &&
    last.language === language.id &&
    !!last.colors
  );
}

function changed({ text: a, tree, from }: Parse, b: string) {
  if (from) return;
  const shorter = Math.min(a.length, b.length);
  let start = 0,
    end = 0;
  while (start < shorter && a.charCodeAt(start) === b.charCodeAt(start)) start++;
  while (end < shorter - start && a.charCodeAt(a.length - 1 - end) === b.charCodeAt(b.length - 1 - end))
    end++;
  if ((start + end) * 2 < Math.max(a.length, b.length)) return;
  return TreeFragment.applyChanges(TreeFragment.addTree(tree), [
    { fromA: start, toA: a.length - end, fromB: start, toB: b.length - end },
  ]);
}

function errors(tree: Tree) {
  let count = 0;
  tree.iterate({
    enter: ({ type }) => {
      if (type.isError) count++;
    },
  });
  return count;
}

// A Git hunk can start inside a class, an object, a tag or a rule. Files do not start indented.
const script: [RegExp, string][] = [
  [/^/, "class _ {"],
  [/^/, "({"],
  [/^\s*[<{]/, "(<a>"],
  [/^\s*([\w:-]+=["'{]|\{\.\.\.|\/?>)/, "(<a "],
];
const openings: Record<string, [RegExp, string][]> = {
  typescript: script.slice(0, 2),
  typescriptreact: script,
  javascript: script,
  javascriptreact: script,
  css: [[/^/, "a{"]],
};

function parse(path: string, { id }: Language, parser: Parser, text: string) {
  const last = parses.get(path);
  const same = last?.parser === parser ? last : undefined;
  if (same?.text === text) {
    parses.delete(path);
    parses.set(path, same);
    return same;
  }
  let best: Parse = { parser, text, tree: parser.parse(text, same && changed(same, text)), from: 0 };
  if (text.length < 20_000 && /^\s*?[ \t]+\S/.test(text) && Object.hasOwn(openings, id)) {
    let fewest = errors(best.tree);
    for (const [start, opening] of openings[id]) {
      if (!fewest) break;
      if (!start.test(text)) continue;
      const tree = parser.parse(opening + text);
      const count = errors(tree);
      if (count < fewest) {
        fewest = count;
        best = { parser, text, tree, from: opening.length };
      }
    }
  }
  parses.delete(path);
  parses.set(path, best);
  let size = 0;
  for (const parse of parses.values()) size += parse.text.length;
  while (parses.size > 8 || size > maxCachedText) {
    const oldest = parses.keys().next().value!;
    size -= parses.get(oldest)!.text.length;
    parses.delete(oldest);
  }
  return best;
}

const brackets = "()[]{}";
const depths = ["bracket0", "bracket1", "bracket2"];
const closers = new Map([
  ["(", ")"],
  ["[", "]"],
  ["{", "}"],
]);
const constants = new Set(["undefined", "NaN", "Infinity"]);

export function highlight(
  text: string,
  path: string,
  starts: number[],
  language: Language,
  parser: Parser,
) {
  const parsed = parse(path, language, parser, text);
  // The tree and its colors have the same lifetime. Switching tabs and opening
  // a split editor should not walk the whole tree again.
  if (parsed.colors && parsed.language === language.id) return parsed.colors;
  const rows: Token[][] = starts.map(() => []);
  const pairs = new Map<number, number>();
  const stack: { at: number; close: string }[] = [];
  const parameters = new Set<string>();
  const json = language.id === "json" || language.id === "jsonc";
  let row = 0;

  function push(start: number, end: number, kind: string) {
    while (start < end) {
      while ((starts[row + 1] ?? Infinity) <= start) row++;
      const stop = Math.min(end, (starts[row + 1] ?? text.length + 1) - 1);
      const last = rows[row].at(-1);
      if (last?.end === start && last.kind === kind) last.end = stop;
      else if (start < stop) rows[row].push({ start, end: stop, kind });
      start = Math.max(stop, starts[row + 1] ?? end);
    }
  }
  // Every bracket stays its own token, so the editor can outline a matched pair.
  function bracket(at: number) {
    const close = closers.get(text[at]);
    let kind = "keyword";
    if (close) {
      kind = depths[stack.length % 3];
      stack.push({ at, close });
    } else if (stack.at(-1)?.close === text[at]) {
      const open = stack.pop()!.at;
      pairs.set(open, at).set(at, open);
      kind = depths[stack.length % 3];
    }
    while ((starts[row + 1] ?? Infinity) <= at) row++;
    rows[row].push({ start: at, end: at + 1, kind });
  }
  const followedBy = (pattern: RegExp, at: number) => {
    pattern.lastIndex = at;
    return pattern.test(text);
  };

  const { tree, from } = parsed;
  highlightTree(
    tree,
    highlighter,
    (treeStart, treeEnd, classes) => {
      const start = treeStart - from,
        end = treeEnd - from;
      let kind = classes.slice(classes.lastIndexOf(" ") + 1);
      if (kind === "bracket") {
        for (let at = start; at < end; at++) {
          if (brackets.includes(text[at])) bracket(at);
          else if (text[at] === "$") push(at, at + 1, "string");
        }
        return;
      }
      if (kind === "name" || kind === "parameter" || kind === "member" || kind === "named") {
        const word = text.slice(start, end).trimEnd();
        if (kind === "parameter") {
          parameters.add(word);
          kind = "variable";
        } else if (kind === "member")
          kind = followedBy(/\s*\??\s*[(<]/y, end)
            ? "function"
            : parameters.has(word) && followedBy(/\s*[,}]/y, end)
              ? "variable"
              : "identifier";
        else if (constants.has(word)) kind = "type";
        else if (kind === "name")
          kind = parameters.has(word) ? "variable" : /^[A-Z]/.test(word) ? "named" : "identifier";
        push(start, start + word.length, kind);
        return;
      }
      if (json && kind === "string" && followedBy(/\s*:/y, end)) kind = "tag";
      push(start, end, kind);
    },
    from,
  );
  parsed.language = language.id;
  return (parsed.colors = { rows, pairs });
}
