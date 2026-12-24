import { expect, test } from "bun:test";
import type { BufferEdit } from "../../../packages/editor/bufferEdits";
import { editFiles } from "./fileEdits";
import type { Workspace } from "../app/workspace";

const rename = (path: string, text: string) => ({
  path,
  edits: [{ start: text.indexOf("old"), end: text.indexOf("old") + 3, text: "new", expect: "old" }],
});
// A disk whose versions are the text itself, as the host's content fingerprints are.
function disk(files: Record<string, string>, refuse?: (path: string, text: string) => boolean) {
  const saves: string[] = [];
  const call = (async (method: string, path: string, text: string, version: string) => {
    if (method === "read") return { text: files[path], version: files[path] };
    if (files[path] !== version) throw Error("Conflict: " + path);
    if (refuse?.(path, text)) throw Error("Cannot write " + path);
    saves.push(path);
    files[path] = text;
    return { version: text };
  }) as Workspace["call"];
  return { files, saves, call };
}
const tab = { "c.ts": { text: "use(old); // unsaved", saved: "use(old);" } };

test("a rename writes clean files to disk and changes unsaved tabs in place", async () => {
  const { files, call } = disk({
    "a.ts": "let old = 1;",
    "b.ts": "print(old);\r\n",
    "c.ts": "use(old);",
  });
  const applied: BufferEdit[] = [];
  await editFiles(
    ["a.ts", "b.ts"].map((path) => rename(path, files[path])).concat(rename("c.ts", tab["c.ts"].text)),
    call,
    { buffers: () => tab, apply: (edits) => applied.push(...edits) },
  );
  expect(files).toEqual({ "a.ts": "let new = 1;", "b.ts": "print(new);\r\n", "c.ts": "use(old);" });
  expect(applied).toEqual([
    { path: "c.ts", before: "use(old); // unsaved", after: "use(new); // unsaved" },
  ]);
});

test("a rename that fails half way puts back the files it wrote", async () => {
  const start = { "a.ts": "let old = 1;", "b.ts": "print(old);", "c.ts": "use(old);" };
  const edits = Object.entries(start).map(([path, text]) => rename(path, text));
  const applied: BufferEdit[] = [];
  const editor = { buffers: () => ({}), apply: (changes: BufferEdit[]) => applied.push(...changes) };

  const refused = disk({ ...start }, (path, text) => path === "c.ts" && text.includes("new"));
  await expect(editFiles(edits, refused.call, editor)).rejects.toThrow("Cannot write c.ts");
  expect(refused.files).toEqual(start);
  expect(refused.saves).toEqual(["a.ts", "b.ts", "b.ts", "a.ts"]);

  // A tab that was typed in since it was read refuses, after the disk was written.
  const typed = disk({ ...start });
  const stale = {
    buffers: () => tab,
    apply: () => {
      throw Error("Unsaved text changed in c.ts");
    },
  };
  const withTab = [...edits.slice(0, 2), rename("c.ts", tab["c.ts"].text)];
  await expect(editFiles(withTab, typed.call, stale)).rejects.toThrow("Unsaved text changed in c.ts");
  expect(typed.files).toEqual(start);

  // A file that something else wrote in the meantime keeps that text, and the failure says so.
  const raced = disk({ ...start }, (path, text) => {
    if (path === "c.ts" && text.includes("new")) raced.files["a.ts"] = "let other = 2;";
    return path === "c.ts";
  });
  await expect(editFiles(edits, raced.call, editor)).rejects.toThrow(
    "The rename stays in 1 file(s) that could not be restored. Cannot write c.ts",
  );
  expect(raced.files).toEqual({ ...start, "a.ts": "let other = 2;" });
  expect(applied).toEqual([]);
});

test("a file that is not the text the rename was made for stops it before anything changes", async () => {
  const { files, saves, call } = disk({ "a.ts": "let old = 1;", "b.ts": "print(newer);" });
  const edits = [rename("a.ts", "let old = 1;"), rename("b.ts", "print(old);")];
  const editor = { buffers: () => ({}), apply: () => {} };
  await expect(editFiles(edits, call, editor)).rejects.toThrow("b.ts changed. Try the rename again.");
  expect(files["a.ts"]).toBe("let old = 1;");
  expect(saves).toEqual([]);
});
