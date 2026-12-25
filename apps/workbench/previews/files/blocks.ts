export type Mark = "strong" | "em" | "u" | "s" | "sup" | "sub";
export type Run = {
  text?: string;
  marks?: Mark[];
  href?: string;
  /** Where the picture is in the package. */
  picture?: string;
};
export type Block =
  | {
      kind: "text";
      runs: Run[];
      /** 1 to 6 for headings. */
      level?: number;
      align?: "center" | "right";
      /** What stands before the text of a list item, and how deep it is in the list. */
      marker?: string;
      depth?: number;
    }
  | { kind: "table"; rows: { blocks: Block[]; columns: number }[][] }
  | { kind: "part"; title: string };

/** A slide under its number. An empty one says so, or it would look like a mistake. */
export const slide = (title: string, content: Block[]): Block[] => [
  { kind: "part", title },
  ...(content.length
    ? content
    : [{ kind: "text" as const, runs: [{ text: "No text or pictures on this slide." }] }]),
];

export const hasContent = (runs: Run[]) => runs.some((run) => run.picture || run.text?.trim());

function roman(number: number) {
  const values = [1000, 900, 500, 400, 100, 90, 50, 40, 10, 9, 5, 4, 1];
  const names = "M CM D CD C XC L XL X IX V IV I".split(" ");
  let text = "";
  for (const [i, value] of values.entries())
    while (number >= value) {
      text += names[i];
      number -= value;
    }
  return text;
}
/** Counts like Word: a, b, … z, aa, bb. */
const letters = (number: number) =>
  String.fromCharCode(97 + ((number - 1) % 26)).repeat(Math.min(10, Math.ceil(number / 26)));
/** The number of a list item, in the way that Word and OpenDocument name it. */
export function listNumber(number: number, format: string) {
  if (number < 1 || number > 3999) return String(number);
  if (format === "lowerLetter" || format === "a") return letters(number);
  if (format === "upperLetter" || format === "A") return letters(number).toUpperCase();
  if (format === "lowerRoman" || format === "i") return roman(number).toLowerCase();
  if (format === "upperRoman" || format === "I") return roman(number);
  return String(number);
}
