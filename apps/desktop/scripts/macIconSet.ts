import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

// Electrobun passes the PNG set to iconutil when it builds the macOS bundle.
export function macIconSet(icon: string) {
  const root = join(import.meta.dir, "..");
  const folder = `.local/${icon}.iconset`;
  mkdirSync(join(root, folder), { recursive: true });
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const name = `icon_${size}x${size}${scale === 2 ? "@2x" : ""}.png`;
      execFileSync("sips", ["-Z", String(size * scale), icon + ".png", "--out", join(folder, name)], {
        cwd: root,
      });
    }
  }
  return folder;
}
