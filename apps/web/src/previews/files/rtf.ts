import { hasContent, type Block, type Mark, type Run } from "./blocks";

/** The code pages of the character sets that a font can name. */
const charsets: Record<number, string> = {
  128: "shift_jis",
  129: "euc-kr",
  134: "gb18030",
  136: "big5",
  161: "windows-1253",
  162: "windows-1254",
  163: "windows-1258",
  177: "windows-1255",
  178: "windows-1256",
  186: "windows-1257",
  204: "windows-1251",
  222: "windows-874",
  238: "windows-1250",
};
const pages: Record<number, string> = {
  932: "shift_jis",
  936: "gb18030",
  949: "euc-kr",
  950: "big5",
  874: "windows-874",
  10000: "macintosh",
};
const symbols = new Map(
  Object.entries({
    tab: "\t",
    line: "\n",
    emdash: "—",
    endash: "–",
    bullet: "•",
    lquote: "‘",
    rquote: "’",
    ldblquote: "“",
    rdblquote: "”",
    emspace: "\u2003",
    enspace: "\u2002",
    "~": "\u00a0",
    _: "\u2011",
    "{": "{",
    "}": "}",
    "\\": "\\",
  }),
);
/** Groups that hold something other than the text of the document. */
const hidden = new Set(
  "fonttbl colortbl stylesheet info pict object header footer headerl headerr headerf footerl footerr footerf footnote annotation fldinst listtable listoverridetable rsidtbl generator themedata datastore xmlnstbl nonshppict bkmkstart bkmkend".split(
    " ",
  ),
);
const marks = new Map<string, Mark>(
  Object.entries({
    b: "strong",
    i: "em",
    ul: "u",
    strike: "s",
    super: "sup",
    sub: "sub",
  }),
);
const token = /\\([a-z]+)(-?\d+)? ?|\\'([\da-f]{2})|\\([^a-z])|([{}])|([^\\{}\r\n]+)|[\r\n]+/gi;

type State = {
  marks: Set<Mark>;
  /** In a group that is not text. */
  skip: boolean;
  /** Text that the author hid. */
  hidden?: boolean;
  fonts: boolean;
  unicode: number;
  page: string;
  level?: number;
  align?: "center" | "right";
  table: boolean;
};

/** Reads the text of a Rich Text file. `text` holds one character for each byte. */
export function readRtf(text: string): Block[] {
  if (!text.startsWith("{\\rtf")) throw Error("This file is damaged or not a Rich Text file.");
  const blocks: Block[] = [];
  const fonts = new Map<number, string>();
  let ansi = "windows-1252";
  let state: State = { marks: new Set(), skip: false, fonts: false, unicode: 1, page: "", table: false };
  const stack: State[] = [];
  let runs: Run[] = [];
  let cell: Block[] = [];
  let row: { blocks: Block[]; columns: number }[] = [];
  let bytes: number[] = [];
  let font = 0;
  /** Characters to leave out, because a Unicode one before them says the same. */
  let ignore = 0;
  let starred = false;

  function flush() {
    if (!bytes.length) return;
    const held = new Uint8Array(bytes);
    bytes = [];
    add(new TextDecoder(state.page || ansi).decode(held));
  }
  function add(text: string) {
    if (state.skip || state.hidden || !text) return;
    const last = runs.at(-1);
    const now = [...state.marks];
    if (last?.marks && String(last.marks) === String(now)) last.text += text;
    else runs.push({ text, marks: now });
  }
  function paragraph() {
    if (hasContent(runs)) {
      const block: Block = { kind: "text", runs, level: state.level, align: state.align };
      (state.table ? cell : blocks).push(block);
    }
    runs = [];
  }
  for (const [, word, number, hex, symbol, brace, plain] of text.matchAll(token)) {
    if (hex) {
      if (ignore) ignore--;
      else if (!state.skip) bytes.push(parseInt(hex, 16));
      continue;
    }
    if (plain) {
      const shown = plain.slice(ignore);
      ignore = Math.max(0, ignore - plain.length);
      if (state.skip) continue;
      // The second byte of an East Asian character can look like a plain letter.
      for (const char of shown) bytes.push(char.charCodeAt(0));
      continue;
    }
    if (word === undefined && !symbol && !brace) continue;
    flush();
    ignore = 0;
    if (brace === "{") {
      stack.push(state);
      state = { ...state, marks: new Set(state.marks) };
      starred = false;
      continue;
    }
    if (brace === "}") {
      // The last paragraph may have no end of its own.
      if (stack.length === 1) paragraph();
      state = stack.pop() ?? state;
      continue;
    }
    if (symbol) {
      if (symbol === "*") starred = true;
      else add(symbols.get(symbol) ?? "");
      continue;
    }
    const value = number === undefined ? undefined : Number(number);
    if (word === "fonttbl") state = { ...state, skip: true, fonts: true };
    else if (hidden.has(word) || (starred && word !== "shppict" && word !== "cs")) state.skip = true;
    starred = false;
    if (word === "f" && value !== undefined) {
      font = value;
      if (!state.fonts) state.page = fonts.get(value) ?? "";
    } else if (word === "fcharset" && state.fonts) fonts.set(font, charsets[value ?? 0] ?? "");
    else if (word === "ansicpg" && value)
      ansi = pages[value] ?? (value >= 1250 && value <= 1258 ? "windows-" + value : ansi);
    else if (word === "uc") state.unicode = value ?? 1;
    if (state.skip) continue;
    if (word === "u" && value !== undefined) {
      add(String.fromCharCode(value & 0xffff));
      ignore = state.unicode;
    } else if (symbols.has(word)) add(symbols.get(word)!);
    else if (marks.has(word)) {
      if (value === 0) state.marks.delete(marks.get(word)!);
      else state.marks.add(marks.get(word)!);
    } else if (word === "v") state.hidden = value !== 0;
    else if (word === "ulnone") state.marks.delete("u");
    else if (word === "nosupersub") {
      state.marks.delete("sup");
      state.marks.delete("sub");
    } else if (word === "plain") {
      state.marks.clear();
      state.hidden = false;
    } else if (word === "pard")
      Object.assign(state, { level: undefined, align: undefined, table: false });
    else if (word === "intbl") state.table = true;
    else if (word === "outlinelevel") state.level = value! < 6 ? value! + 1 : undefined;
    else if (word === "qc") state.align = "center";
    else if (word === "qr") state.align = "right";
    else if (word === "ql" || word === "qj") state.align = undefined;
    else if (word === "par" || word === "sect") paragraph();
    else if (word === "cell") {
      state.table = true;
      paragraph();
      row.push({ blocks: cell, columns: 1 });
      cell = [];
    } else if (word === "row") {
      const last = blocks.at(-1);
      if (last?.kind === "table") last.rows.push(row);
      else blocks.push({ kind: "table", rows: [row] });
      row = [];
    }
  }
  flush();
  paragraph();
  return blocks;
}
