import type { Terminal } from "@xterm/xterm";

const shapes: Record<number, string> = { 0xe0b6: "start", 0xe0b0: "arrow", 0xe0b4: "end" };
const color = (rgb: number) => "#" + rgb.toString(16).padStart(6, "0");

/**
 * Draws the shapes between the chips of the host's path prompt. Few fonts have them, and none
 * fills a line with spacing. Each row with a prompt gets a layer over its chips.
 */
export function drawPathPrompt(term: Terminal) {
  const screen = term.element!.querySelector(".xterm-screen")!;
  const layers = new Map<number, HTMLElement>();
  const cell = term.buffer.normal.getNullCell();
  function draw(row: number) {
    const buffer = term.buffer.active;
    const line = buffer.getLine(buffer.viewportY + row);
    // A pane that got narrower wraps the prompts it has.
    let first = buffer.viewportY + row;
    while (buffer.getLine(first)?.isWrapped) first--;
    if (!line || buffer.getLine(first)?.getCell(0, cell)?.getCode() !== 0xe0b6) return;
    const layer = document.createElement("div");
    layer.className = "term-chips";
    let width = 0;
    while (width < term.cols) {
      const shape = shapes[line.getCell(width++, cell)?.getCode() ?? 0];
      if (!shape) continue;
      const box = document.createElement("i");
      box.dataset.shape = shape;
      box.style.setProperty("--at", String(width - 1));
      box.style.color = color(cell.getFgColor());
      if (cell.isBgRGB()) box.style.backgroundColor = color(cell.getBgColor());
      layer.append(box);
      if (shape === "end") break;
    }
    if (!layer.childElementCount) return;
    layer.style.setProperty("--cells", String(width));
    layer.style.width = `${(100 * width) / term.cols}%`;
    layer.style.height = `${100 / term.rows}%`;
    layer.style.top = `${(100 * row) / term.rows}%`;
    screen.append(layer);
    layers.set(row, layer);
  }
  term.onResize(() => {
    for (const layer of layers.values()) layer.remove();
    layers.clear();
  });
  term.onRender(({ start, end }) => {
    for (let row = start; row <= end; row++) {
      layers.get(row)?.remove();
      layers.delete(row);
      draw(row);
    }
  });
}
