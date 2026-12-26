import { test, expect } from "bun:test";
import { parseNotebook } from "./notebook";

const read = (cells: unknown[], metadata = {}) =>
  parseNotebook(JSON.stringify({ nbformat: 4, metadata, cells }));
const outputs = (...list: unknown[]) =>
  read([{ cell_type: "code", source: "", outputs: list }]).cells[0].outputs;

test("reads cells with their source and language", () => {
  const notebook = read(
    [
      { cell_type: "markdown", source: ["# Title\n", "text"] },
      { cell_type: "code", source: "1 + 1", outputs: [] },
      { cell_type: "code", source: "2".repeat(200_000) },
    ],
    { language_info: { name: "julia" } },
  );
  expect(notebook.language).toBe("julia");
  expect(notebook.cells.map((cell) => [cell.kind, cell.source.slice(0, 20)])).toEqual([
    ["markdown", "# Title\ntext"],
    ["code", "1 + 1"],
    ["code", "2".repeat(20)],
  ]);
  expect(notebook.cells[2].source).toHaveLength(100_002);
});

test("shows a result as an image, else as text, and never as a web page", () => {
  expect(
    outputs(
      { output_type: "display_data", data: { "text/plain": "<Figure>", "image/png": ["aGk\n", "="] } },
      { output_type: "execute_result", data: { "text/html": "<b>1</b>", "text/plain": ["a\n", "b"] } },
      { output_type: "display_data", data: { "text/html": "<script>1</script>" } },
      { output_type: "display_data", data: { "image/svg+xml": "<svg>#</svg>" } },
    ),
  ).toEqual([
    { kind: "image", url: "data:image/png;base64,aGk=" },
    { kind: "text", text: "a\nb" },
    { kind: "note", text: "This output has no text or image (text/html)." },
    { kind: "image", url: "data:image/svg+xml,%3Csvg%3E%23%3C%2Fsvg%3E" },
  ]);
});

test("takes the colors out of errors and cuts very long output", () => {
  const [error, long] = outputs(
    { output_type: "error", ename: "E", evalue: "no", traceback: ["\u001b[0;31mE\u001b[0m", "no"] },
    { output_type: "stream", name: "stdout", text: "x".repeat(50_000) },
  );
  expect(error).toEqual({ kind: "error", text: "E\nno" });
  expect(long.kind === "text" && long.text.length).toBe(20_002);
});

test("shows where a progress bar ended, and Markdown in place of the name of its object", () => {
  expect(
    outputs(
      { output_type: "stream", name: "stderr", text: ["\r 10%|#  |", "\r100%|###|\u001b[A\n", "done"] },
      {
        output_type: "display_data",
        data: { "text/plain": "<IPython.core.display.Markdown object>", "text/markdown": "**Best**" },
      },
    ),
  ).toEqual([
    { kind: "text", text: "100%|###|\ndone" },
    { kind: "markdown", text: "**Best**" },
  ]);
});

test("refuses files that are not notebooks and survives broken cells", () => {
  expect(() => parseNotebook("{")).toThrow("not valid JSON");
  expect(() => parseNotebook('{"worksheets": []}')).toThrow("format 4");
  expect(() => parseNotebook("null")).toThrow("format 4");
  expect(read([null, { source: 4, outputs: "x" }, { outputs: [null] }]).cells).toHaveLength(3);
});
