import type { BufferEdit } from "../../../packages/editor/bufferEdits";
import { editFile } from "../../../packages/editor/edits";
import type { FileEdits } from "../../../packages/editor/language/protocol";
import type { SearchBuffers } from "../../../packages/workspace/searchText";
import type { ApplySearchEdits } from "../search/replace";
import type { Workspace } from "../app/workspace";

/**
 * Applies a rename to the files it reaches, all of them or none. An unsaved tab changes in
 * place, where it can be undone, and every other file changes on disk.
 */
export async function editFiles(
  edits: FileEdits[],
  request: Workspace["call"],
  editor: { buffers: () => SearchBuffers; apply: ApplySearchEdits },
) {
  const open = editor.buffers();
  const unsaved: BufferEdit[] = [];
  const saved: (BufferEdit & { version: string })[] = [];
  // Every file is checked before the first one changes.
  for (const { path, edits: changes } of edits) {
    const tab = Object.hasOwn(open, path) ? open[path] : undefined;
    const disk = tab && tab.text !== tab.saved ? undefined : await request("read", path);
    const before = disk ? disk.text : tab!.text;
    const after = editFile(before, changes);
    if (after === undefined) throw Error(path + " changed. Try the rename again.");
    if (disk) saved.push({ path, before, after, version: disk.version });
    else unsaved.push({ path, before, after });
  }
  const written: typeof saved = [];
  try {
    for (const edit of saved) {
      const { version } = await request("save", edit.path, edit.after, edit.version);
      written.push({ ...edit, version });
    }
    // The tabs come last, since they change together or not at all. A tab whose text changed
    // since it was read refuses.
    if (unsaved.length) editor.apply(unsaved);
  } catch (error) {
    const failure = error instanceof Error ? error : Error(String(error));
    let left = written.length;
    for (const { path, before, version } of written.reverse()) {
      try {
        await request("save", path, before, version);
        left--;
      } catch {
        // Whatever changed the file since then keeps its text.
      }
    }
    if (left)
      failure.message = `The rename stays in ${left} file(s) that could not be restored. ${failure.message}`;
    throw failure;
  }
}
