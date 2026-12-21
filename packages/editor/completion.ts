import type { TextBuffer } from "./model";

// Lexical suggestions only. Prefer property names after a dot, then reuse words
// from other open files without a project scan or background language service.
export function suggestions(buffers: Iterable<TextBuffer>, text: string, pos: number) {
  const prefix = text.slice(0, pos).match(/[\w$]*$/)![0];
  const member = text[pos - prefix.length - 1] === ".";
  const options = new Set<string>();
  for (const buffer of buffers) {
    const words = member ? /([a-zA-Z_$][\w$]*)\??\s*:|\.([a-zA-Z_$][\w$]*)/g : /([a-zA-Z_$][\w$]+)/g;
    for (const result of buffer.text.matchAll(words)) {
      const word = result[1] ?? result[2];
      if (word !== prefix && word.toLowerCase().startsWith(prefix.toLowerCase())) options.add(word);
      if (options.size >= 200) break;
    }
  }
  return { start: pos - prefix.length, end: pos, items: [...options].sort(), index: 0 };
}
