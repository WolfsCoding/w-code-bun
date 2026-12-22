import { caret, TextBuffer } from "./model";

export type BufferEdit = { path: string; before: string; after: string };
// Text models by path, one map per workspace. The same path in two projects is two files.
const workspaces = new Map<string, Map<string, TextBuffer>>();
export function buffersOf(workspace = "") {
  let buffers = workspaces.get(workspace);
  if (!buffers) workspaces.set(workspace, (buffers = new Map()));
  return buffers;
}

// A recovered file may not have had an editor mounted yet. Seed its undo
// history with the recovered text so opening it later still permits Undo.
export function editDirtyBuffers(
  edits: BufferEdit[],
  current: Record<string, { text: string; saved: string }>,
  workspace?: string,
) {
  const buffers = buffersOf(workspace);
  const seen = new Set<string>();
  const planned = edits.map(({ path, before, after }) => {
    const file = Object.hasOwn(current, path) && current[path];
    const model = buffers.get(path);
    if (!file || file.text !== before || file.saved === before || (model && model.value !== before))
      throw Error("Unsaved text changed in " + path + ". Review the matches again.");
    if (seen.has(path) || after.includes("\0") || new TextEncoder().encode(after).length > 1024 * 1024)
      throw Error("Invalid replacement in " + path);
    seen.add(path);
    return { path, model: model ?? new TextBuffer(before, path), after };
  });
  for (const { path, model, after } of planned) {
    if (model.value === after) continue;
    const view = model.views.values().next().value;
    model.reload(after, view ?? caret(0));
    buffers.set(path, model);
  }
}
