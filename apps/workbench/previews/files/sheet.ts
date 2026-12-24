import { maxColumns, maxRows } from "../csv";

export type SheetData = { head: string[]; rows: string[][]; columns: number; note?: string };
export function columnName(index: number): string {
  const last = String.fromCharCode(65 + (index % 26));
  return index < 26 ? last : columnName(Math.floor(index / 26) - 1) + last;
}
/** Collects the cells of a sheet, up to the size of table that can be shown. */
export function grid() {
  const rows: string[][] = [];
  let columns = 0;
  let cut = false;
  const inside = (index: number, limit: number) => {
    if (index >= 0 && index < limit) return true;
    cut = true;
    return false;
  };
  const fits = (column: number) => inside(column, maxColumns);
  const open = (row: number) => inside(row, maxRows);
  return {
    fits,
    open,
    set(row: number, column: number, text: string) {
      if (!text || !open(row) || !fits(column)) return;
      while (rows.length <= row) rows.push([]);
      const cells = rows[row];
      while (cells.length < column) cells.push("");
      cells[column] = text;
      columns = Math.max(columns, column + 1);
    },
    done: (): SheetData => ({
      rows,
      columns,
      head: Array.from({ length: columns }, (_, i) => columnName(i)),
      note:
        "Cell values only. Charts, images, and formatting are not shown." +
        (cut ? " The sheet is larger. This is its first part." : ""),
    }),
  };
}
