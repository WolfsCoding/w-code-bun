/** Decoding happens in memory, so a larger one stays a file. */
const largestHeic = 50 * 1024 * 1024;

/** Windows and some browsers give a HEIC photo no type. */
const isHeic = ({ name, type }: Pick<File, "name" | "type">) =>
  /^image\/hei[cf]$/i.test(type) ||
  (/^(application\/octet-stream)?$/i.test(type) && /\.hei[cf]$/i.test(name));

/** The type to send a picture as. No provider takes HEIC, AVIF or BMP. Nothing for other files. */
export function sentType(file: Pick<File, "name" | "type">) {
  if (isHeic(file)) return "image/jpeg";
  if (/^image\/(avif|bmp)$/.test(file.type)) return "image/webp";
  if (/^image\/(jpeg|png|gif|webp)$/.test(file.type)) return file.type;
}

/** The name of a picture that was converted to a type. */
export const convertedName = (name: string, type: string) =>
  name.replace(/\.(hei[cf]|avif|bmp|dib)$/i, "") + (type === "image/jpeg" ? ".jpg" : ".webp");

/** Nothing for a picture that will not open. */
export async function openPicture(file: File) {
  const image = await createImageBitmap(file).catch(() => undefined);
  if (image || !isHeic(file) || file.size > largestHeic) return image;
  try {
    // The variant without eval, which the policy of the page forbids. It loads with the first photo.
    const { heicTo } = await import("heic-to/csp");
    return await heicTo({ blob: file, type: "bitmap" });
  } catch {}
}
