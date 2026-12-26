/** Decoding happens in memory, so a larger one stays a file. */
const largestHeic = 50 * 1024 * 1024;

const extensions: Record<string, string> = { jpg: "jpeg", jfif: "jpeg", dib: "bmp", heif: "heic" };
/** The type of a file, by its name when the system gave it none. Windows does so for HEIC photos. */
export function pictureType({ name, type }: Pick<File, "name" | "type">) {
  if (!/^(application\/octet-stream)?$/i.test(type)) return type.toLowerCase();
  const extension = /\.(\w+)$/.exec(name)?.[1].toLowerCase() ?? "";
  return "image/" + (extensions[extension] ?? extension);
}
const isHeic = (file: File) => /^image\/hei[cf]$/.test(pictureType(file));

/** The type to send a picture as. No provider takes HEIC, AVIF or BMP. Nothing for other files. */
export function sentType(file: Pick<File, "name" | "type">) {
  const type = pictureType(file);
  if (/^image\/hei[cf]$/.test(type)) return "image/jpeg";
  if (/^image\/(avif|bmp)$/.test(type)) return "image/webp";
  if (/^image\/(jpeg|png|gif|webp)$/.test(type)) return type;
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
