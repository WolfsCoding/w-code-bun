// The icons and which names they belong to come from the VS Code extension vscicons.
import theme from "./iconTheme.json";

/** Types the extension leaves out that it has a fitting icon for. */
const ADDED = {
  bash_profile: "console",
  bashrc: "console",
  "code-workspace": "vscode",
  diff: "git",
  editorconfig: "editorconfig",
  eot: "font",
  gemspec: "ruby",
  heic: "image",
  heif: "image",
  htm: "html",
  icns: "image",
  lhs: "haskell",
  luau: "lua",
  m2t: "video",
  m2ts: "video",
  odp: "powerpoint",
  ods: "table",
  odt: "word",
  pyi: "python",
  pyw: "python",
  pyx: "python",
  tif: "image",
  war: "jar",
  wast: "webassembly",
  zprofile: "console",
  zshenv: "console",
  zshrc: "console",
};
const names = new Map(Object.entries(theme.fileNames));
const extensions = new Map(Object.entries({ ...ADDED, ...theme.fileExtensions }));
const folders = new Map(Object.entries(theme.folderNames));

const basename = (path: string) => path.slice(path.lastIndexOf("/") + 1).toLowerCase();

export function fileIcon(path: string) {
  const name = basename(path);
  let icon = names.get(name);
  // The longest extension wins, so `app.test.ts` is a test first.
  for (let dot = name.indexOf("."); !icon && dot >= 0; dot = name.indexOf(".", dot + 1))
    icon = extensions.get(name.slice(dot + 1));
  return icon ?? "file";
}

export function folderIcon(path: string, open: boolean) {
  return (folders.get(basename(path)) ?? "folder") + (open ? "_open" : "");
}

export const iconUrl = (icon: string) => `/file-icons/${icon}.svg`;

const WHITE = new Set(
  (
    "accessibility agentsmd chess circleci code-climate crystal denizenscript drizzle drone expo favicon " +
    "githubcopilot hcl istanbul lock next oxc semantic-release snowpack stitches stylelint vercel wakatime"
  ).split(" "),
);
/** Darkens the icons that are drawn in white, in a light theme. */
export const iconFilter = (icon: string) => (WHITE.has(icon) ? "var(--white-icon)" : "none");

/** Lets a tree row name its icon. Only the images of rows on screen are loaded. */
export const ICON_CSS = [
  ...new Set([
    "file",
    ...names.values(),
    ...extensions.values(),
    ...["folder", ...folders.values()].flatMap((icon) => [icon, icon + "_open"]),
  ]),
]
  .map(
    (icon) =>
      `[data-file-icon='${icon}'] {--icon:url("${iconUrl(icon)}");--icon-filter:${iconFilter(icon)}}`,
  )
  .join("\n");
