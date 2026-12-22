import { afterEach, expect, test } from "bun:test";
import { buffersOf, editDirtyBuffers } from "./bufferEdits";

const buffers = buffersOf();
import { caret, TextBuffer } from "./model";

afterEach(() => {
  buffers.clear();
});

test("replacements remain undoable in both a previously edited and a recovered buffer", () => {
  const open = new TextBuffer("base");
  open.change("draft", caret(0), caret(5), true);
  buffers.set("a", open);
  const current = { a: { text: "draft", saved: "base" }, b: { text: "draft\r\n", saved: "" } };
  editDirtyBuffers(
    [
      { path: "a", before: "draft", after: "changed" },
      { path: "b", before: "draft\r\n", after: "changed\r\n" },
    ],
    current,
  );
  const recovered = buffers.get("b")!;
  expect(open.value).toBe("changed");
  expect(recovered.value).toBe("changed\r\n");
  open.history();
  recovered.history();
  expect(open.value).toBe("draft");
  expect(recovered.value).toBe("draft\r\n");
  open.history();
  expect(open.value).toBe("base");
  recovered.history(true);
  expect(recovered.value).toBe("changed\r\n");
});

test("rejects a stale model, stale preview, duplicate or saved file before the first edit", () => {
  const open = new TextBuffer("draft");
  buffers.set("a", open);
  buffers.set("b", new TextBuffer("more typing"));
  const current = {
    a: { text: "draft", saved: "" },
    b: { text: "draft", saved: "" },
    c: { text: "draft", saved: "draft" },
  };
  const edit = { path: "a", before: "draft", after: "new" };
  for (const path of ["b", "c", "a", "missing"])
    expect(() => editDirtyBuffers([edit, { ...edit, path }], current)).toThrow();
  expect(() => editDirtyBuffers([{ ...edit, before: "old" }], current)).toThrow();
  expect(open.value).toBe("draft");
  expect(open.history()).toBeUndefined();
});
