export function checkImages(images: string[]) {
  if (
    !Array.isArray(images) ||
    images.length > 4 ||
    images.some(
      (url) =>
        typeof url !== "string" ||
        url.length > 3000000 ||
        !/^data:image\/(jpeg|png|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(url),
    )
  )
    throw Error("Invalid image attachment");
}

/**
 * One line of Claude's stream-json input. With `steer`, a running turn takes the message in
 * between two steps instead of after its end, and Claude echoes it under that uuid.
 */
export function claudeMessage(prompt: string, images: string[] = [], steer?: string) {
  checkImages(images);
  const content: unknown[] = images.map((url) => ({
    type: "image",
    source: { type: "base64", media_type: url.slice(5, url.indexOf(";")), data: url.split(",")[1] },
  }));
  content.push({ type: "text", text: prompt });
  const message = { type: "user", message: { role: "user", content } };
  return JSON.stringify(steer ? { ...message, priority: "next", uuid: steer } : message) + "\n";
}
