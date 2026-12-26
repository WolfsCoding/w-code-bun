import { existsSync } from "node:fs";
import { join } from "node:path";
import { imageType } from "@w-code/contracts/project";

// Where T3 Code looks for a project's favicon, in its order. Icons named in page sources
// are not followed.
const favicons = [
  "favicon.svg",
  "favicon.ico",
  "favicon.png",
  "public/favicon.svg",
  "public/favicon.ico",
  "public/favicon.png",
  "web/public/favicon.svg",
  "web/public/favicon.ico",
  "web/public/favicon.png",
  "app/favicon.ico",
  "app/favicon.png",
  "app/icon.svg",
  "app/icon.png",
  "app/icon.ico",
  "src/favicon.ico",
  "src/favicon.svg",
  "src/app/favicon.ico",
  "src/app/icon.svg",
  "src/app/icon.png",
  "assets/icon.svg",
  "assets/icon.png",
  "assets/logo.svg",
  "assets/logo.png",
  ".idea/icon.svg",
  "web/favicon.png",
  "static/favicon.svg",
  "static/favicon.ico",
  "static/favicon.png",
  "src/lib/assets/favicon.svg",
];
const limit = 1024 * 1024;

/** The favicon a project folder holds, by its path from the folder. */
export const findFavicon = (root: string) => favicons.find((path) => existsSync(join(root, path)));

/** An image file as a data URL, or null when it is too large to show as an icon. */
export async function imageUrl(file: string) {
  const type = imageType(file);
  const image = Bun.file(file);
  if (!type || image.size > limit) return null;
  return `data:${type};base64,${Buffer.from(await image.arrayBuffer()).toString("base64")}`;
}
