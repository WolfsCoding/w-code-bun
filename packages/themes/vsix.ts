import { posix } from "node:path";
import { inflateRawSync } from "node:zlib";
import { maxThemeFile, parseJsonc, parseVsCode, titleOf, type ImportedTheme } from "./files";

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const maxThemes = 40;
const maxIncludes = 8;

/** Reads single files of a ZIP archive. None may unpack to more than a theme file may hold. */
function unzip(archive: Buffer) {
  const end = archive.lastIndexOf("PK\x05\x06");
  if (end < 0) throw Error("That extension package could not be opened.");
  const entries = new Map<string, number>();
  let at = archive.readUInt32LE(end + 16);
  for (let left = archive.readUInt16LE(end + 10); left; left--) {
    const name = at + 46;
    const size = archive.readUInt16LE(at + 28);
    entries.set(archive.toString("utf8", name, name + size), at);
    at = name + size + archive.readUInt16LE(at + 30) + archive.readUInt16LE(at + 32);
  }
  return (path: string) => {
    const entry = entries.get(path);
    if (entry === undefined) throw Error("The extension package has no " + path);
    const local = archive.readUInt32LE(entry + 42);
    const start = local + 30 + archive.readUInt16LE(local + 26) + archive.readUInt16LE(local + 28);
    const data = archive.subarray(start, start + archive.readUInt32LE(entry + 20));
    if (!archive.readUInt16LE(entry + 10)) return data.toString("utf8", 0, maxThemeFile);
    return inflateRawSync(data, { maxOutputLength: maxThemeFile }).toString("utf8");
  };
}

// The part of a property list that TextMate themes use: dictionaries, lists and texts.
function parsePlist(source: string): unknown {
  const root: unknown[] = [];
  const open: (unknown[] | Json)[] = [root];
  let key = "";
  function put(value: unknown) {
    const into = open.at(-1)!;
    if (Array.isArray(into)) into.push(value);
    else into[key] = value;
  }
  const plain = source.replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  for (const [, tag, text, name] of plain.matchAll(/<(key|string)>([^<]*)<\/|<(\/?(?:dict|array))>/g)) {
    if (tag === "key") key = text;
    else if (tag) put(text);
    else if (name.startsWith("/")) open.length > 1 && open.pop();
    else {
      const value = name === "array" ? [] : (Object.create(null) as Json);
      put(value);
      open.push(value);
    }
  }
  return root[0];
}
function parseTextMate(source: string) {
  const theme = parsePlist(source);
  const rules = isRecord(theme) && Array.isArray(theme.settings) ? theme.settings : [];
  // The rule without a scope holds the colors of the editor itself.
  const { settings } = rules.findLast((rule) => isRecord(rule) && !rule.scope) ?? {};
  const own = isRecord(settings) ? settings : {};
  return {
    tokenColors: rules,
    colors: {
      ...(own.background ? { "editor.background": own.background } : {}),
      ...(own.foreground ? { "editor.foreground": own.foreground } : {}),
    },
  };
}

/**
 * The color themes of a VS Code extension. The package is untrusted: nothing in it runs or is
 * written anywhere, and of its theme files only the colors are read.
 */
export function parseVsix(archive: Buffer): ImportedTheme[] {
  const read = unzip(archive);
  const manifest = parseJsonc(read("extension/package.json"));
  const contributes = isRecord(manifest) && manifest.contributes;
  const listed = isRecord(contributes) && Array.isArray(contributes.themes) ? contributes.themes : [];
  const files = new Map<string, Json>();
  function load(path: string, includes = 0): { colors: Json; tokenColors: unknown[] } {
    if (includes > maxIncludes) throw Error("Theme includes are nested too deeply.");
    if (/\.tmTheme$/i.test(path)) return parseTextMate(read(path));
    if (!files.has(path)) {
      const value = parseJsonc(read(path));
      files.set(path, isRecord(value) ? value : {});
    }
    const { include, colors, tokenColors } = files.get(path)!;
    const beside = (name: string) => posix.join(posix.dirname(path), name.replaceAll("\\", "/"));
    const base = typeof include === "string" ? load(beside(include), includes + 1) : undefined;
    const tokens =
      typeof tokenColors === "string"
        ? parseTextMate(read(beside(tokenColors)))
        : { colors: {}, tokenColors: Array.isArray(tokenColors) ? tokenColors : [] };
    return {
      colors: { ...base?.colors, ...(isRecord(colors) ? colors : {}), ...tokens.colors },
      // Later rules win ties, so the including file's rules follow those of its base.
      tokenColors: [...(base?.tokenColors ?? []), ...tokens.tokenColors],
    };
  }
  return listed.slice(0, maxThemes).flatMap((theme: unknown): ImportedTheme[] => {
    if (!isRecord(theme) || typeof theme.path !== "string") return [];
    const path = posix.join("extension", theme.path.replaceAll("\\", "/"));
    // A label in percent signs is the key of a translated text.
    const label = typeof theme.label === "string" && !/^%.*%$/.test(theme.label) ? theme.label : "";
    const type = theme.uiTheme === "vs" ? "light" : theme.uiTheme;
    try {
      const name = titleOf(posix.basename(path));
      return [{ name, ...parseVsCode({ ...load(path), type, displayName: label }) }];
    } catch {
      return [];
    }
  });
}
