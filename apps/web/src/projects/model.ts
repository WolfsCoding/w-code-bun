import {
  firstEmoji,
  imageType,
  monogramText,
  type Project,
  type ProjectAction,
  type ProjectColor,
  type ProjectIcon,
} from "@w-code/contracts/project";
import { previewAddress } from "@w-code/contracts/preview";
import { shortcutText } from "../ui/shortcut";

/** The name a project has until it is given one. */
export const folderName = (root: string) => root.split(/[\\/]/).filter(Boolean).pop() ?? root;

/** What tells the checkouts of a project apart: the folders' names, or full paths where they repeat. */
export function checkoutNames(roots: readonly string[]) {
  const names = roots.map(folderName);
  return names.map((name, i) => (names.indexOf(name) === names.lastIndexOf(name) ? name : roots[i]));
}

/** The letters on the tile of a project without an icon. */
export const tileText = (name: string) => (name[0] + name.slice(-1)).toUpperCase();

export const glyphLabel = (name: string) =>
  name
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");

/** The icon names that hold every word of `query`. */
export function matchGlyphs(names: readonly string[], query: string) {
  const words = query
    .trim()
    .toLowerCase()
    .split(/[\s-]+/)
    .filter(Boolean);
  return names.filter((name) => words.every((word) => name.includes(word)));
}

/** What the icon picker edits. Each kind keeps its own value while another is shown. */
export type IconDraft = {
  kind: "glyph" | "emoji" | "monogram";
  glyph: string;
  color: ProjectColor;
  letters: string;
  emoji: string;
};

export function iconDraft(current: ProjectIcon | undefined, name: string): IconDraft {
  return {
    kind: current && current.kind !== "file" ? current.kind : "glyph",
    glyph: current?.kind === "glyph" ? current.name : "folder-code",
    color: current?.kind === "glyph" || current?.kind === "monogram" ? current.color : "pink",
    letters: current?.kind === "monogram" ? current.text : (monogramText(tileText(name)) ?? ""),
    emoji: current?.kind === "emoji" ? current.emoji : "💻",
  };
}

/** The icon a draft stands for, or undefined while its letters or emoji are not valid. */
export function draftIcon(draft: IconDraft): ProjectIcon | undefined {
  if (draft.kind === "glyph") return { kind: "glyph", name: draft.glyph, color: draft.color };
  if (draft.kind === "emoji") {
    const emoji = firstEmoji(draft.emoji);
    return emoji ? { kind: "emoji", emoji } : undefined;
  }
  const text = monogramText(draft.letters);
  return text ? { kind: "monogram", text, color: draft.color } : undefined;
}

export function iconSummary(icon: ProjectIcon | undefined) {
  if (!icon) return "Automatic";
  if (icon.kind === "glyph") return glyphLabel(icon.name) + " · " + icon.color;
  if (icon.kind === "monogram") return icon.text + " · " + icon.color;
  return icon.kind === "emoji" ? icon.emoji : icon.path;
}

/** The image files among `paths` that hold every word of `query`, shortest path first. */
export function matchImages(paths: readonly string[], query: string, limit = 50) {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return paths
    .filter((path) => imageType(path) && words.every((word) => path.toLowerCase().includes(word)))
    .sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b))
    .slice(0, limit);
}

const chords = (prefix: string, keys: string) => Array.from(keys, (key) => prefix + key);
// What the workbench, its editor and text fields handle under a fixed chord. A shifted key
// reports the character it types, so the brackets and the backquote are here twice.
const fixedShortcuts = new Set([
  ...chords("Ctrl+", "ACDFGHJKMOUVWXYZ123456789`[]\\/"),
  ...chords("Ctrl+Shift+", "AHKLMOPSVZ`~[]{}"),
  "Ctrl+Space",
  "Ctrl+Alt+Shift+P",
]);
export const isFixedShortcut = (shortcut: string) =>
  fixedShortcuts.has(shortcut) ||
  /(^|\+)Enter$|^(Shift\+)?(Tab|Space|Arrow\w+|Home|End|Page\w+)$/.test(shortcut);

/** Why `action` cannot join `saved`. `command` is the workbench command that has its shortcut. */
export function actionProblem(
  action: ProjectAction,
  saved: readonly ProjectAction[],
  command: string | undefined,
) {
  if (!action.name.trim()) return "Name is required.";
  if (!action.command.trim()) return "Command is required.";
  if (action.previewUrl && !previewAddress(action.previewUrl))
    return "Enter an HTTPS address, or one on this computer such as http://localhost:3000.";
  if (!action.shortcut) return;
  const shown = shortcutText(action.shortcut);
  if (isFixedShortcut(action.shortcut)) return shown + " is built in and cannot be assigned.";
  const other =
    command ?? saved.find((item) => item.id !== action.id && item.shortcut === action.shortcut)?.name;
  return other === undefined ? undefined : `${shown} is already assigned to ${other}.`;
}

/** `saved` with `action` in place of the one it edits, or at the end. */
export const saveAction = (saved: readonly ProjectAction[], action: ProjectAction) =>
  saved.some((item) => item.id === action.id)
    ? saved.map((item) => (item.id === action.id ? action : item))
    : [...saved, action];

/** Pinned projects first, each part in the order the projects were added. */
export const orderProjects = <P extends Pick<Project, "pinned">>(projects: readonly P[]) => [
  ...projects.filter((project) => project.pinned),
  ...projects.filter((project) => !project.pinned),
];

/** Sorts `items` as `order` lists their ids. Items it does not list follow in their own order. */
export function keepOrder<T extends { id: string }>(items: readonly T[], order: readonly string[]) {
  const rank = (item: T) => {
    const index = order.indexOf(item.id);
    return index < 0 ? order.length : index;
  };
  return [...items].sort((a, b) => rank(a) - rank(b));
}
