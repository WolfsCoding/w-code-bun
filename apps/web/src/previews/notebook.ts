import { readAnsi } from "../chat/ansi";

export type NotebookOutput =
  { kind: "text" | "error" | "note" | "markdown"; text: string } | { kind: "image"; url: string };
export type NotebookCell = {
  kind: "code" | "markdown" | "raw";
  source: string;
  outputs: NotebookOutput[];
};
export type Notebook = { language: string; cells: NotebookCell[] };

/** Longer outputs are cut, since a loop can print megabytes. */
const maxOutput = 20_000;
const maxSource = 100_000;

type Json = Record<string, unknown>;
const object = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
const array = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
/** Notebooks store a text as one string or as a list of lines. */
const textOf = (value: unknown) =>
  typeof value === "string"
    ? value
    : array(value)
        .filter((line) => typeof line === "string")
        .join("");
const cut = (text: string, limit: number) => (text.length > limit ? text.slice(0, limit) + "\n…" : text);
/** The text of an output without terminal colors and the steps of a progress bar. */
const plain = (value: unknown) =>
  cut(
    readAnsi(textOf(value))
      .map((run) => run.text)
      .join(""),
    maxOutput,
  );

/** The first form of a result this viewer can show without running or loading anything. */
function resultOf(data: Json): NotebookOutput {
  for (const type of ["image/png", "image/jpeg", "image/gif", "image/webp"])
    if (data[type])
      return { kind: "image", url: `data:${type};base64,${textOf(data[type]).replace(/\s/g, "")}` };
  if (data["image/svg+xml"])
    return {
      kind: "image",
      url: "data:image/svg+xml," + encodeURIComponent(textOf(data["image/svg+xml"])),
    };
  if (data["text/markdown"])
    return { kind: "markdown", text: cut(textOf(data["text/markdown"]), maxOutput) };
  for (const type of ["text/plain", "text/latex", "application/json"])
    if (data[type])
      return {
        kind: "text",
        text: plain(type === "application/json" ? JSON.stringify(data[type], null, 2) : data[type]),
      };
  return { kind: "note", text: `This output has no text or image (${Object.keys(data).join(", ")}).` };
}

function outputOf(value: unknown): NotebookOutput {
  const output = object(value);
  if (output.output_type === "stream") return { kind: "text", text: plain(output.text) };
  if (output.output_type === "error") {
    const trace = array(output.traceback).join("\n");
    return { kind: "error", text: plain(trace || `${output.ename}: ${output.evalue}`) };
  }
  return resultOf(object(output.data));
}

/** Reads a Jupyter notebook of format 4, the only one written since 2015. */
export function parseNotebook(text: string): Notebook {
  let file: Json;
  try {
    file = object(JSON.parse(text));
  } catch {
    throw Error("This notebook is not valid JSON.");
  }
  if (!Array.isArray(file.cells)) throw Error("This is not a notebook of format 4.");
  const metadata = object(file.metadata);
  const language =
    object(metadata.language_info).name ?? object(metadata.kernelspec).language ?? "python";
  return {
    language: String(language),
    cells: file.cells.map((value) => {
      const cell = object(value);
      const kind = cell.cell_type === "markdown" || cell.cell_type === "raw" ? cell.cell_type : "code";
      return {
        kind,
        source: cut(textOf(cell.source), maxSource),
        outputs: kind === "code" ? array(cell.outputs).map(outputOf) : [],
      };
    }),
  };
}
