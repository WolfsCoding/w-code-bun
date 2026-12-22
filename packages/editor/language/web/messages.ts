import type { CompletionList, FormatOptions, Highlight, Hover, Problem, TextEdit } from "../protocol";

export type Calls = {
  check: { call: {}; result: Problem[] };
  complete: { call: { position: number }; result: CompletionList };
  hover: { call: { position: number }; result: Hover };
  highlights: { call: { position: number }; result: Highlight[] };
  format: { call: {}; result: TextEdit[] };
  closeTag: { call: { position: number }; result: string };
};
export type Call = { [K in keyof Calls]: { kind: K } & Calls[K]["call"] }[keyof Calls];
export type WebLanguage = "html" | "css" | "json" | "jsonc";
// Every request carries the whole text, so the worker keeps nothing between them.
export type Request = Call & {
  id: number;
  language: WebLanguage;
  /** The file's name, which picks the schema of a JSON file. */
  name: string;
  text: string;
  format: FormatOptions;
};
export type Reply = { id: number; result?: unknown };
