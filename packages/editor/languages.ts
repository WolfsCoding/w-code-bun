import type { Parser } from "@lezer/common";
import { parsers } from "./parsers";

/**
 * What the editor knows about one kind of file. A plugin adds a language by registering one of
 * these, and its completions, diagnostics and the rest by registering a service for the id.
 */
export type Language = {
  id: string;
  /** Lowercase extensions with their dot, such as ".ts". */
  extensions: string[];
  /** Whole lowercase file names, such as "tsconfig.json". They win over extensions. */
  names?: string[];
  comments?: { line?: string; block?: [open: string, close: string] };
  /** A Lezer parser whose nodes carry highlight tags. Without one the file gets lexical colors. */
  parser?: Parser;
};

const byExtension = new Map<string, Language>();
const byName = new Map<string, Language>();

/** A later registration takes over the extensions and names it claims. Returns its removal. */
export function registerLanguage(language: Language) {
  for (const extension of language.extensions) byExtension.set(extension, language);
  for (const name of language.names ?? []) byName.set(name, language);
  return () => {
    for (const extension of language.extensions)
      if (byExtension.get(extension) === language) byExtension.delete(extension);
    for (const name of language.names ?? []) if (byName.get(name) === language) byName.delete(name);
  };
}

export function languageOf(path: string): Language | undefined {
  const name = path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1).toLowerCase();
  const dot = name.lastIndexOf(".");
  return byName.get(name) ?? (dot < 0 ? undefined : byExtension.get(name.slice(dot)));
}

const c: Language["comments"] = { line: "//", block: ["/*", "*/"] };
const hash: Language["comments"] = { line: "#" };
const builtin: Language[] = [
  {
    id: "typescript",
    extensions: [".ts", ".mts", ".cts"],
    comments: c,
    parser: parsers.typescript,
  },
  { id: "typescriptreact", extensions: [".tsx"], comments: c, parser: parsers.typescriptreact },
  { id: "javascript", extensions: [".js", ".mjs", ".cjs"], comments: c, parser: parsers.javascript },
  { id: "javascriptreact", extensions: [".jsx"], comments: c, parser: parsers.javascript },
  {
    id: "html",
    extensions: [".html", ".htm"],
    comments: { block: ["<!--", "-->"] },
    parser: parsers.html,
  },
  { id: "css", extensions: [".css"], comments: { block: ["/*", "*/"] }, parser: parsers.css },
  { id: "json", extensions: [".json"], parser: parsers.json },
  {
    id: "jsonc",
    extensions: [".jsonc"],
    names: ["tsconfig.json", "jsconfig.json"],
    comments: c,
    parser: parsers.jsonc,
  },
  { id: "python", extensions: [".py"], comments: hash },
  { id: "ruby", extensions: [".rb"], comments: hash },
  { id: "shellscript", extensions: [".sh"], comments: hash },
  { id: "yaml", extensions: [".yml", ".yaml"], comments: hash },
  { id: "toml", extensions: [".toml"], comments: hash },
  { id: "powershell", extensions: [".ps1"], comments: hash },
  { id: "sql", extensions: [".sql"], comments: { line: "--" } },
];
for (const language of builtin) registerLanguage(language);
