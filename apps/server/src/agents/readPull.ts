const MAX_PATCH = 8000;
const MAX_PAGE = 60_000;
type File = { filename: string; patch?: string };
/** Cuts long patches, and leaves the last ones out once the page is long. `path` gives one whole. */
export function patchesForAgent<T extends File>(files: T[], path?: string) {
  if (path !== undefined) {
    const file = files.find((item) => item.filename === path);
    if (!file) throw Error("That file is not on this page of the changes.");
    return [file];
  }
  let left = MAX_PAGE;
  return files.map((file) => {
    if (!file.patch) return file;
    const patch = file.patch.slice(0, Math.min(MAX_PATCH, left));
    left -= patch.length;
    const cut = file.patch.length - patch.length;
    return cut
      ? { ...file, patch: `${patch}\n… ${cut} more characters. Pass its name as \`path\` for all.` }
      : file;
  });
}
