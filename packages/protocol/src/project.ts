import type { SharedPreferences } from "@w-code/preferences";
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

/** `value` as actions the host may save, or undefined when one of them is not valid. */
export function parseProjectActions(value: unknown): ProjectAction[] | undefined {
  if (!Array.isArray(value) || value.length > 100) return;
  const line = (text: unknown, limit: number): text is string =>
    typeof text === "string" && !!text.trim() && text.length <= limit && !/\p{Cc}/u.test(text);
  const actions: ProjectAction[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") return;
    const { id, name, command, icon, shortcut } = item as Record<string, unknown>;
    if (!line(id, 64) || !line(name, 100) || !line(command, 4096)) return;
    if (!actionIcons.includes(icon as ActionIcon) || actions.some((other) => other.id === id)) return;
    if (shortcut !== undefined && !line(shortcut, 40)) return;
    const options = parseActionOptions(item);
    if (!options) return;
    const action = { id, name: name.trim(), command: command.trim(), icon: icon as ActionIcon };
    actions.push({ ...action, ...(shortcut !== undefined && { shortcut }), ...options });
  }
  return actions;
}

type ActionOptions = Omit<ProjectAction, "id" | "name" | "command" | "icon" | "shortcut" | "allowed">;
/** When an action runs by itself and what it previews. Only what differs from the default is kept. */
function parseActionOptions(item: object): ActionOptions | undefined {
  const { runOnWorktreeCreate, runOnSettle, stopOnSettle, previewUrl, autoOpenPreview } = item as Record<
    string,
    unknown
  >;
  const wait = "async" in item ? item.async : undefined;
  const switches = [runOnWorktreeCreate, runOnSettle, stopOnSettle, autoOpenPreview, wait];
  if (switches.some((value) => value !== undefined && typeof value !== "boolean")) return;
  const preview = typeof previewUrl === "string" ? previewUrl.trim() : previewUrl;
  if (preview !== undefined && preview !== "")
    if (typeof preview !== "string" || preview.length > 2048 || !previewAddress(preview)) return;
  return {
    ...(runOnWorktreeCreate === true && { runOnWorktreeCreate, ...(wait === false && { async: wait }) }),
    ...(runOnSettle === true && { runOnSettle }),
    ...(stopOnSettle === true && { stopOnSettle }),
    ...(preview && { previewUrl: preview, ...(autoOpenPreview === true && { autoOpenPreview }) }),
  };
}

const isColor = (value: unknown): value is ProjectColor => projectColors.includes(value as ProjectColor);

/** `value` as an icon the host may save, or undefined when it is not one. */
export function parseProjectIcon(value: unknown): ProjectIcon | undefined {
  if (!value || typeof value !== "object") return;
  const icon = value as Record<string, unknown>;
  if (icon.kind === "glyph") {
    const { name, color } = icon;
    if (typeof name !== "string" || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) || name.length > 64) return;
    return isColor(color) ? { kind: "glyph", name, color } : undefined;
  }
  if (icon.kind === "emoji") {
    const emoji = typeof icon.emoji === "string" ? firstEmoji(icon.emoji) : undefined;
    return emoji && emoji === icon.emoji ? { kind: "emoji", emoji } : undefined;
  }
  if (icon.kind === "monogram") {
    const text = typeof icon.text === "string" ? monogramText(icon.text) : undefined;
    return text && isColor(icon.color) ? { kind: "monogram", text, color: icon.color } : undefined;
  }
  if (icon.kind === "file") {
    const { path } = icon;
    if (typeof path !== "string" || !path || path.length > 1024 || !imageType(path)) return;
    return { kind: "file", path };
  }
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
const submoduleModes = ["none", "top-level", "recursive"] as const;

/** Reads the text of `w.json`. The first mistake in it is thrown and nothing of it is used. */
export function parseProjectConfig(text: string): ProjectConfig {
  let config: unknown;
  try {
    config = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    throw Error("is not valid JSON.");
  }
  if (!config || typeof config !== "object" || Array.isArray(config)) throw Error("holds no settings.");
  const {
    scripts = [],
    ignoreRepositories = [],
    iconPath,
    worktreeSparsePatternsPath: sparse,
    defaultThreadEnvMode: start,
    worktreeSubmodules,
  } = config as Record<string, unknown>;
  if (!Array.isArray(scripts) || scripts.length > 50) throw Error("needs a list of up to 50 scripts.");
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
  if (
    !Array.isArray(ignoreRepositories) ||
    ignoreRepositories.length > 200 ||
    !ignoreRepositories.every((path) => typeof path === "string")
  )
    throw Error("needs a list of folders in ignoreRepositories.");
  const ignored = ignoreRepositories.map((path) =>
    path.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/+$/, ""),
  );
  const isPath = (path: unknown): path is string =>
    typeof path === "string" && !!path.trim() && path.length <= 1024 && !/\p{Cc}/u.test(path);
  if (iconPath !== undefined && !(isPath(iconPath) && imageType(iconPath)))
    throw Error("needs the path of an image in iconPath.");
  if (sparse !== undefined && !isPath(sparse))
    throw Error("needs the path of a file in worktreeSparsePatternsPath.");
  if (start !== undefined && start !== "local" && start !== "worktree")
    throw Error('needs "local" or "worktree" in defaultThreadEnvMode.');
  const submodules = submoduleModes.find((mode) => mode === worktreeSubmodules);
  if (worktreeSubmodules !== undefined && !submodules)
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
