/** Draws on a picture of the page, and makes it small enough for a message. */
export async function asWebp(image: string, draw?: (context: CanvasRenderingContext2D) => void) {
  const picture = new Image();
  picture.src = image;
  await picture.decode();
  const canvas = document.createElement("canvas");
  canvas.width = picture.naturalWidth;
  canvas.height = picture.naturalHeight;
  const context = canvas.getContext("2d")!;
  context.drawImage(picture, 0, 0);
  draw?.(context);
  return canvas.toDataURL("image/webp", 0.92);
}
