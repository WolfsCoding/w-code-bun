import type { SharedPreferences } from "@w-code/preferences";
import { parseWhen } from "@w-code/preferences/when";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HyphenatedName, NonBlankString } from "./baseSchemas";
import { previewAddress } from "./preview";

export const projectColors = [
  "gray",
  "red",
  "orange",
  "amber",
  "yellow",
  "lime",
  "green",
  "emerald",
  "teal",
  "cyan",
  "sky",
  "blue",
  "indigo",
  "violet",
  "purple",
  "fuchsia",
  "pink",
  "rose",
] as const;
export type ProjectColor = (typeof projectColors)[number];

/** What a project shows in place of the icon found in its folder. */
export type ProjectIcon =
  | { kind: "glyph"; name: string; color: ProjectColor }
  | { kind: "emoji"; emoji: string }
  | { kind: "monogram"; text: string; color: ProjectColor }
  /** An image inside the project folder, by its path from the project root. */
  | { kind: "file"; path: string };

export const actionIcons = ["play", "test", "lint", "configure", "build", "debug"] as const;
export type ActionIcon = (typeof actionIcons)[number];

/** A named command of a project. The user runs it in the terminal of a thread. */
export type ProjectAction = {
  id: string;
  name: string;
  /** One line, typed into a new shell. */
  command: string;
  icon: ActionIcon;
  /** A chord such as Ctrl+Alt+T or F5. */
  shortcut?: string;
  shortcutWhen?: string;
  /** Runs by itself in each worktree W Code makes. */
  runOnWorktreeCreate?: true;
  /** With `runOnWorktreeCreate`, holds messages to the agent until the command has succeeded. */
  async?: false;
  /** Runs by itself in a worktree once the last thread in it settles. */
  runOnSettle?: true;
  /** Ends the action's terminals when their thread settles. */
  stopOnSettle?: true;
  /** What the command serves: an HTTPS address, or one on this computer. */
  previewUrl?: string;
  /** Opens the preview once its server answers. */
  autoOpenPreview?: true;
  /** Only on an action from the project's `w.json`: whether the user allowed it as it is now. */
  allowed?: boolean;
};

/** A folder the user added. Its id is opaque to the workbench. */
export type Project = {
  id: string;
  root: string;
  /** The name the user gave it, or the folder's name. */
  name: string;
  icon?: ProjectIcon;
  /** Pinned projects come first wherever projects are listed. */
  pinned?: true;
  /** An archived project is hidden with its threads until it is restored. */
  archived?: true;
  /** Without a list of its own, a project has the default actions from the preferences. */
  actions?: ProjectAction[];
  /** Folders elsewhere that the user added to the project, by their full paths. */
  tracked?: string[];
};
export const maxTracked = 128;
/** An empty name puts the folder's name back, and a null icon the one found in the folder. */
export type ProjectPatch = {
  name?: string;
  icon?: ProjectIcon | null;
  pinned?: boolean;
  /** Replaces the whole list. Null puts the default actions back. */
  actions?: ProjectAction[] | null;
  /** The full path of a folder to add to `tracked`, or to take out. */
  track?: string;
  untrack?: string;
};

export type ProjectFolder = {
  path: string;
  name: string;
  state: "git" | "plain" | "missing";
  /** It is in the project's folder, so nobody had to add it. */
  found?: true;
};
export type ProjectFolders = {
  folders: ProjectFolder[];
  /** What the project's `.code-workspace` file lists besides them. */
  suggested: Pick<ProjectFolder, "path" | "name">[];
};
/** Where a project's repository comes from, and the project's folder in it, empty for all of it. */
export type ProjectRemote = { address: string; path: string };

/** The folder a new project gets, as T3 Code names it. */
export function projectFolderName(name: string) {
  const slug = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, 64)
    .replace(/-+$/, "");
  // Windows refuses these as file names.
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(slug) ? slug + "-project" : slug || "project";
}

export const imageTypes: Record<string, string> = {
  svg: "image/svg+xml",
  ico: "image/x-icon",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
};
export const imageType = (path: string): string | undefined =>
  imageTypes[path.slice(path.lastIndexOf(".") + 1).toLowerCase()];

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const first = (text: string) => graphemes.segment(text)[Symbol.iterator]().next().value?.segment;

/** One or two letters or numbers in capitals, or undefined when `text` is anything else. */
export function monogramText(text: string) {
  const letters = text.normalize("NFKC").trim().toUpperCase();
  if (!/^[\p{L}\p{N}][\p{L}\p{N}\p{M}]*$/u.test(letters)) return;
  return Array.from(graphemes.segment(letters)).length <= 2 ? letters : undefined;
}

/** The emoji `text` starts with. */
export function firstEmoji(text: string) {
  const glyph = first(text.trim());
  if (!glyph || glyph.length > 32) return;
  const emoji =
    /\p{Extended_Pictographic}/u.test(glyph) ||
    /^\p{Regional_Indicator}{2}$/u.test(glyph) ||
    /^[#*0-9]\uFE0F?\u20E3$/u.test(glyph);
  return emoji ? glyph : undefined;
}

const line = (limit: number) =>
  NonBlankString.check(
    Schema.isMaxLength(limit),
    Schema.makeFilter((text) => !/\p{Cc}/u.test(text)),
  );
const Preview = Schema.Trim.check(
  Schema.isMaxLength(2048),
  Schema.makeFilter((url) => !url || !!previewAddress(url)),
);
const decodeAction = Schema.decodeUnknownOption(
  Schema.Struct({
    id: line(64),
    name: line(100),
    command: line(4096),
    icon: Schema.Literals(actionIcons),
    shortcut: Schema.optional(line(40)),
    shortcutWhen: Schema.optional(line(256).check(Schema.makeFilter((text) => !!parseWhen(text)))),
    runOnWorktreeCreate: Schema.optional(Schema.Boolean),
    async: Schema.optional(Schema.Boolean),
    runOnSettle: Schema.optional(Schema.Boolean),
    stopOnSettle: Schema.optional(Schema.Boolean),
    previewUrl: Schema.optional(Preview),
    autoOpenPreview: Schema.optional(Schema.Boolean),
  }),
);

/** `value` as actions the host may save, or undefined when one of them is not valid. */
export function parseProjectActions(value: unknown): ProjectAction[] | undefined {
  if (!Array.isArray(value) || value.length > 100) return;
  const actions: ProjectAction[] = [];
  const ids = new Set<string>();
  for (const item of value) {
    const decoded = decodeAction(item);
    if (Option.isNone(decoded)) return;
    const {
      id,
      name,
      command,
      icon,
      shortcut,
      shortcutWhen,
      runOnWorktreeCreate,
      async: wait,
      runOnSettle,
      stopOnSettle,
      previewUrl,
      autoOpenPreview,
    } = decoded.value;
    if (ids.has(id)) return;
    ids.add(id);
    // Keep only deviations from the defaults. Approval never comes from the caller.
    actions.push({
      id,
      name: name.trim(),
      command: command.trim(),
      icon,
      ...(shortcut !== undefined && { shortcut }),
      ...(shortcut && shortcutWhen && { shortcutWhen }),
      ...(runOnWorktreeCreate && { runOnWorktreeCreate, ...(wait === false && { async: wait }) }),
      ...(runOnSettle && { runOnSettle }),
      ...(stopOnSettle && { stopOnSettle }),
      ...(previewUrl && { previewUrl, ...(autoOpenPreview && { autoOpenPreview }) }),
    });
  }
  return actions;
}

const Color = Schema.Literals(projectColors);
const decodeIcon = Schema.decodeUnknownOption(
  Schema.Union([
    Schema.Struct({ kind: Schema.Literal("glyph"), name: HyphenatedName, color: Color }),
    Schema.Struct({
      kind: Schema.Literal("emoji"),
      emoji: Schema.String.check(Schema.makeFilter((emoji) => firstEmoji(emoji) === emoji)),
    }),
    Schema.Struct({ kind: Schema.Literal("monogram"), text: Schema.String, color: Color }),
    Schema.Struct({
      kind: Schema.Literal("file"),
      path: Schema.NonEmptyString.check(
        Schema.isMaxLength(1024),
        Schema.makeFilter((path) => !!imageType(path)),
      ),
    }),
  ]),
);

/** `value` as an icon the host may save, or undefined when it is not one. */
export function parseProjectIcon(value: unknown): ProjectIcon | undefined {
  const decoded = decodeIcon(value);
  if (Option.isNone(decoded)) return;
  const icon = decoded.value;
  if (icon.kind !== "monogram") return icon;
  const text = monogramText(icon.text);
  return text ? { ...icon, text } : undefined;
}

/** The file in a project's folder that shares its actions with everyone who opens the project. */
export const configFile = "w.json";
export type ProjectConfig = {
  actions: ProjectAction[];
  /** Folders whose repositories are left out, relative to the project. */
  ignored: string[];
  /** The image shown for the project unless the user picks an icon. */
  icon?: string;
  /** The file with the sparse checkout patterns of new worktrees. */
  sparsePatterns?: string;
  settings?: SharedPreferences;
  /** Why the file could not be used. */
  problem?: string;
};

const threadStarts = { local: "checkout", worktree: "worktree" } as const;
const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const isConfig = Schema.is(Schema.Record(Schema.String, Schema.Unknown));
const isScripts = Schema.is(Schema.Array(Schema.Unknown).check(Schema.isMaxLength(50)));
const isFolders = Schema.is(Schema.Array(Schema.String).check(Schema.isMaxLength(200)));
const isPath = Schema.is(line(1024));
const isStart = Schema.is(Schema.Literals(["local", "worktree"]));
const isSubmodules = Schema.is(Schema.Literals(["none", "top-level", "recursive"]));

/** Reads the text of `w.json`. The first mistake in it is thrown and nothing of it is used. */
export function parseProjectConfig(text: string): ProjectConfig {
  if (typeof text !== "string") throw Error("is not valid JSON.");
  const config = decodeJson(text.replace(/^\uFEFF/, ""));
  if (Option.isNone(config)) throw Error("is not valid JSON.");
  if (!isConfig(config.value)) throw Error("holds no settings.");
  const {
    scripts = [],
    ignoreRepositories = [],
    iconPath,
    worktreeSparsePatternsPath: sparse,
    defaultThreadEnvMode: start,
    worktreeSubmodules: submodules,
  } = config.value;
  if (!isScripts(scripts)) throw Error("needs a list of up to 50 scripts.");
  const names = new Set<string>();
  const actions = scripts.map((script: unknown, index) => {
    const item = { icon: "play", ...(script as Record<string, unknown> | null) };
    const name = "name" in item && typeof item.name === "string" ? item.name.trim() : "";
    const where = `has a mistake in script ${index + 1}${name && ` (${name.slice(0, 50)})`}`;
    if (name.length > 50) throw Error(where + ". Its name is longer than 50 characters.");
    // Characters nobody sees could make a command read as another one when it is allowed.
    if (/\p{Cf}/u.test(Object.values(item).join("\n")))
      throw Error(where + ". It holds invisible characters.");
    const [action] =
      parseProjectActions([{ ...item, id: configFile + "/" + name, shortcut: undefined }]) ?? [];
    if (!action) throw Error(where + ".");
    if (names.has(name)) throw Error(where + ". Another script has the same name.");
    names.add(name);
    return action;
  });
  if (!isFolders(ignoreRepositories)) throw Error("needs a list of folders in ignoreRepositories.");
  const ignored = ignoreRepositories.map((path) =>
    path.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/+$/, ""),
  );
  if (iconPath !== undefined && !(isPath(iconPath) && imageType(iconPath)))
    throw Error("needs the path of an image in iconPath.");
  if (sparse !== undefined && !isPath(sparse))
    throw Error("needs the path of a file in worktreeSparsePatternsPath.");
  if (start !== undefined && !isStart(start))
    throw Error('needs "local" or "worktree" in defaultThreadEnvMode.');
  if (submodules !== undefined && !isSubmodules(submodules))
    throw Error('needs "none", "top-level" or "recursive" in worktreeSubmodules.');
  const settings: SharedPreferences = {
    ...(start && { threadStart: threadStarts[start] }),
    ...(submodules && { worktreeSubmodules: submodules }),
  };
  return {
    actions,
    ignored,
    ...(iconPath && { icon: iconPath }),
    ...(sparse && { sparsePatterns: sparse }),
    ...((start || submodules) && { settings }),
  };
}
