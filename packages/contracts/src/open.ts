import * as Schema from "effect/Schema";

/** Another app on this computer that can open a file or folder. */
export type OpenTarget = {
  /** An editor's id, or "default" for the app the system opens the file with. */
  id: string;
  label: string;
};
/** Where the cursor goes, counted from 1. */
export type Place = { line: number; column?: number };

const programs =
  /\.(?:exe|com|scr|pif|bat|cmd|ps1|psm1|jse?|vb[es]?|ws[fh]|hta|ms[icpu]|cpl|lnk|url|reg|inf|scf|jar|jnlp|pyw?|pyz|rb|pl|sh|bash|zsh|command|tool|workflow|app|appref-ms|appx|appxbundle|msix|msixbundle|application|gadget|chm|hlp|library-ms|search-ms|settingcontent-ms|desktop|appimage|run|deb|rpm|pkg|dmg|iso|img|vhdx?|xll|webloc|terminal)[. ]*$/i;
/** Whether the system would run the file, or what it points to, instead of showing it. */
export const runsWhenOpened = (path: string) => programs.test(path);

const isPosition = Schema.is(Schema.Int.check(Schema.isGreaterThan(0)));

export function checkPlace(place: unknown): Place | undefined {
  if (place == null) return;
  const { line, column } = place as Record<string, unknown>;
  if (!isPosition(line) || (column !== undefined && !isPosition(column)))
    throw Error("Invalid position");
  return { line, column };
}
