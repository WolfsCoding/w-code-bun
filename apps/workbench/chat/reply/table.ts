const rows = (table: HTMLTableElement) =>
  Array.from(table.rows, (row) => Array.from(row.cells, (cell) => cell.innerText.trim()));

const quoted = (cell: string) => (/[",\r\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell);
export const csv = (cells: string[][]) => cells.map((row) => row.map(quoted).join(",")).join("\r\n");
export const tableCsv = (table: HTMLTableElement) => csv(rows(table));

/** The table without the workbench's own markup, so that mail and documents paste a plain table. */
export function tableHtml(table: HTMLTableElement) {
  const copy = table.cloneNode(true) as HTMLTableElement;
  for (const element of [copy, ...copy.querySelectorAll("*")]) {
    if (element.matches("button")) {
      element.replaceWith(...element.childNodes);
      continue;
    }
    const href = element.matches("a") && element.getAttribute("href");
    const align = element instanceof HTMLElement && element.style.textAlign;
    for (const { name } of [...element.attributes]) element.removeAttribute(name);
    if (href) element.setAttribute("href", href);
    if (align) element.setAttribute("align", align);
  }
  return copy.outerHTML;
}
