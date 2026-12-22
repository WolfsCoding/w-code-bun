import type { TextBuffer } from "../model";

// Offsets are UTF-16 units in the buffer's LF text, like everything else in the editor.
export type Range = { start: number; end: number };
export type TextEdit = Range & { text: string };

export type Problem = Range & {
  message: string;
  /** Names the check, such as "ts(2322)". */
  code: string;
  severity: "error" | "warning" | "hint";
  /** Code that is never used is dimmed. */
  unused?: boolean;
  deprecated?: boolean;
};

export type CompletionKind =
  | "method"
  | "function"
  | "constructor"
  | "field"
  | "property"
  | "variable"
  | "constant"
  | "class"
  | "interface"
  | "type"
  | "enum"
  | "enumMember"
  | "module"
  | "keyword"
  | "snippet"
  | "tag"
  | "attribute"
  | "value"
  | "unit"
  | "color"
  | "file"
  | "folder"
  | "word";

export type Completion = {
  label: string;
  kind: CompletionKind;
  /** Shown dimmed beside the label, such as the module an import comes from. */
  detail?: string;
  /** Orders items that match equally well. Defaults to the label. */
  sort?: string;
  /** The text matched against what was typed. Defaults to the label. */
  filter?: string;
  /** Inserted in place of the label. */
  insert?: string;
  /** Where the caret lands in the inserted text. Defaults to its end. */
  caret?: number;
  /** Replaced by the insertion. Defaults to the word left of the caret. */
  range?: Range;
  /** Typing one of these accepts the item first. */
  commit?: string;
  /** Accepting the item asks for suggestions again, such as the values of a property. */
  retrigger?: boolean;
  deprecated?: boolean;
  /** Handed back to `resolve`. */
  data?: unknown;
};
export type CompletionList = {
  items: Completion[];
  /** More items exist than were sent, so the next keystroke asks again. */
  incomplete?: boolean;
};
export type CompletionDetail = {
  /** Code, such as a signature. */
  signature?: string;
  documentation?: string;
  /** Applied with the insertion, such as the import an item needs. */
  edits?: TextEdit[];
};

export type Hover = Range & { signature?: string; documentation?: string };

export type Signature = {
  label: string;
  /** Where each parameter sits in the label. */
  parameters: (Range & { documentation?: string })[];
  documentation?: string;
};
export type SignatureHelp = { signatures: Signature[]; active: number; parameter: number };

/** A place in a file. The path is null when the editor cannot open the file. */
export type Target = {
  path: string | null;
  /** One-based. */
  line: number;
  column: number;
  length: number;
};
export type Highlight = Range & { write: boolean };
export type Fix = { title: string; edits: TextEdit[] };
/** Edits of one file. `expect` holds the text each edit replaces, to detect a stale file. */
export type FileEdits = { path: string; edits: (TextEdit & { expect: string })[] };
export type Rename = Range & { name: string };

export type Doc = {
  /** The root of the workspace that holds the file, or "" outside one. */
  workspace: string;
  path: string;
  /** The open files of the workspace by path, with their unsaved text. */
  buffers: Map<string, TextBuffer>;
};
export type FormatOptions = { tabSize: number; spaces: boolean };

/**
 * What a language can offer the editor. Every method is optional and may answer undefined,
 * and the editor then falls back to what it does for plain text. A plugin registers one with
 * `registerService` for the language ids it serves.
 */
export type LanguageService = {
  /** Typing one of these opens suggestions, besides letters. */
  completionTriggers?: string;
  signatureTriggers?: string;
  /** Typing one of these asks `closeTag` for text to insert after the caret. */
  closeTagTriggers?: string;
  check?(doc: Doc, signal: AbortSignal): Promise<Problem[] | undefined>;
  complete?(
    doc: Doc,
    position: number,
    trigger: string | undefined,
    signal: AbortSignal,
  ): Promise<CompletionList | undefined>;
  resolve?(
    doc: Doc,
    position: number,
    item: Completion,
    signal: AbortSignal,
  ): Promise<CompletionDetail | undefined>;
  hover?(doc: Doc, position: number, signal: AbortSignal): Promise<Hover | undefined>;
  signature?(
    doc: Doc,
    position: number,
    trigger: string | undefined,
    signal: AbortSignal,
  ): Promise<SignatureHelp | undefined>;
  definition?(doc: Doc, position: number, signal: AbortSignal): Promise<Target[] | undefined>;
  highlights?(doc: Doc, position: number, signal: AbortSignal): Promise<Highlight[] | undefined>;
  format?(doc: Doc, options: FormatOptions, signal: AbortSignal): Promise<TextEdit[] | undefined>;
  fixes?(doc: Doc, range: Range, signal: AbortSignal): Promise<Fix[] | undefined>;
  /** The symbol at the position, if it can be renamed. */
  renameAt?(doc: Doc, position: number, signal: AbortSignal): Promise<Rename | undefined>;
  rename?(
    doc: Doc,
    position: number,
    name: string,
    signal: AbortSignal,
  ): Promise<FileEdits[] | undefined>;
  closeTag?(doc: Doc, position: number, signal: AbortSignal): Promise<string | undefined>;
};
