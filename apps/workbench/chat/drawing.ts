/** Marks on a picture, in its own pixels. Adapted from T3 Code's ImageAnnotationOverlay.tsx. */
export type Point = { x: number; y: number };
export type Size = { width: number; height: number };
export type Line = { path: string; color: string; width: number };
export type Label = Point & { text: string; color: string; outline: string; size: number };
export type Mark = Line | Label;

/** A smooth curve through the points. */
export function strokePath(points: Point[]) {
  const last = points.at(-1)!;
  const curves = points.slice(1, -1).map((point, i) => {
    const next = points[i + 2];
    return `Q ${point.x} ${point.y} ${(point.x + next.x) / 2} ${(point.y + next.y) / 2}`;
  });
  return [`M ${points[0].x} ${points[0].y}`, ...curves, `L ${last.x} ${last.y}`].join(" ");
}

/** An arrow whose tip stays in the picture. Nothing while it is shorter than it is wide. */
export function arrowPath(from: Point, to: Point, width: number, picture: Size) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const reach = Math.min(
    1,
    dx ? ((dx > 0 ? picture.width : 0) - from.x) / dx : 1,
    dy ? ((dy > 0 ? picture.height : 0) - from.y) / dy : 1,
  );
  const length = Math.hypot(dx, dy) * reach;
  if (length < width) return "";
  const tip = { x: from.x + dx * reach, y: from.y + dy * reach };
  const angle = Math.atan2(dy, dx);
  const head = Math.min(width * 4.5, length * 0.65);
  const side = (turn: number) =>
    `${tip.x - head * Math.cos(angle + turn)} ${tip.y - head * Math.sin(angle + turn)}`;
  const point = `${tip.x} ${tip.y}`;
  return `M ${from.x} ${from.y} L ${point} M ${side(-Math.PI / 7)} L ${point} L ${side(Math.PI / 7)}`;
}

export const labelFamily = "system-ui, sans-serif";
export const outlineWidth = (size: number) => size / 7;
function write(context: OffscreenCanvasRenderingContext2D, size: number) {
  context.font = `600 ${size}px ${labelFamily}`;
  context.direction = "ltr";
  context.textAlign = "left";
}

/** Puts a text with its upper left corner at a point, made smaller and moved until it fits. */
export function placeLabel({ x, y, ...label }: Label, picture: Size): Label {
  const context = new OffscreenCanvas(1, 1).getContext("2d")!;
  const measure = (size: number) => {
    write(context, size);
    const box = context.measureText(label.text);
    const edge = outlineWidth(size) / 2;
    return {
      left: box.actualBoundingBoxLeft + edge,
      right: box.actualBoundingBoxRight + edge,
      top: box.actualBoundingBoxAscent + edge,
      bottom: box.actualBoundingBoxDescent + edge,
    };
  };
  const wanted = measure(label.size);
  const size =
    label.size *
    Math.min(
      1,
      picture.width / (wanted.left + wanted.right + 2),
      picture.height / (wanted.top + wanted.bottom + 2),
    );
  const { left, right, top, bottom } = measure(size);
  return {
    ...label,
    size,
    x: Math.max(left, Math.min(x, picture.width - right)),
    y: Math.max(top, Math.min(y + top, picture.height - bottom)),
  };
}

/** The picture with its marks, as a file of the same type, or a PNG where a canvas has no such type. */
export async function flatten(image: HTMLImageElement, marks: Mark[], name: string) {
  const canvas = new OffscreenCanvas(image.naturalWidth, image.naturalHeight);
  const context = canvas.getContext("2d")!;
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  context.lineCap = "round";
  context.lineJoin = "round";
  for (const mark of marks) {
    if ("path" in mark) {
      context.strokeStyle = mark.color;
      context.lineWidth = mark.width;
      context.stroke(new Path2D(mark.path));
    } else {
      write(context, mark.size);
      context.strokeStyle = mark.outline;
      context.lineWidth = outlineWidth(mark.size);
      context.strokeText(mark.text, mark.x, mark.y);
      context.fillStyle = mark.color;
      context.fillText(mark.text, mark.x, mark.y);
    }
  }
  const kept = /\.(jpe?g|webp)$/i.exec(name)?.[1].toLowerCase();
  const type = kept ? "image/" + kept.replace("jpg", "jpeg") : "image/png";
  const blob = await canvas.convertToBlob({ type, quality: 0.92 });
  return new File([blob], kept ? name : name.replace(/\.\w{1,5}$/, "") + ".png", { type });
}
