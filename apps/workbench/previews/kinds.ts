const kinds = {
  image: ["apng", "avif", "bmp", "gif", "ico", "jpeg", "jpg", "png", "svg", "webp"],
  pdf: ["pdf"],
  markdown: ["md", "markdown", "mdown", "mkd", "mdx"],
  table: ["csv", "tsv"],
  html: ["htm", "html"],
};
export type PreviewKind = keyof typeof kinds;

const byExtension = new Map(
  Object.entries(kinds).flatMap(([kind, all]) => all.map((name) => [name, kind as PreviewKind])),
);
const extension = (path: string) => /\.([^./]+)$/.exec(path)?.[1].toLowerCase() ?? "";

/** How a file can be shown other than as text, by its name. */
export const previewOf = (path: string) => byExtension.get(extension(path));

/** Whether the editor can show the file too. The others have nothing to read as text. */
export function hasSource(path: string) {
  const kind = previewOf(path);
  return !kind || (kind === "image" ? extension(path) === "svg" : kind !== "pdf");
}

/** Whether an editor group shows the preview of a file instead of its text. */
export const showsPreview = (path: string, group: { rendered?: string[] }) =>
  !hasSource(path) || (!!previewOf(path) && !!group.rendered?.includes(path));
