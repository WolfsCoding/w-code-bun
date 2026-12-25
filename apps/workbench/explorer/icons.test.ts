import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileIcon, folderIcon, ICON_CSS } from "./icons";

test("a file gets the icon of its name, then of its longest extension", () => {
  expect(fileIcon("src/package.json")).toBe("nodejs");
  expect(fileIcon("AGENTS.md")).toBe("agentsmd");
  expect(fileIcon("src/app.test.ts")).toBe("testts");
  expect(fileIcon("src/app.orbit.ts")).toBe("typescript");
  expect(fileIcon(".zshrc")).toBe("console");
  for (const name of ["orbit", "a.constructor", "constructor"]) expect(fileIcon(name)).toBe("file");
});

test("a folder gets the icon of its name, open or closed", () => {
  expect(folderIcon("apps/SRC", false)).toBe("folder_src");
  expect(folderIcon("src", true)).toBe("folder_src_open");
  expect(folderIcon("orbit", false)).toBe("folder");
  expect(folderIcon("constructor", true)).toBe("folder_open");
});

test("every icon has an image", () => {
  const images = [...ICON_CSS.matchAll(/url\("\/([^"]+)"\)/g)].map(([, path]) => path);
  expect(images.length).toBeGreaterThan(700);
  const assets = join(import.meta.dir, "../../../assets");
  expect(images.filter((path) => !existsSync(join(assets, path)))).toEqual([]);
});
