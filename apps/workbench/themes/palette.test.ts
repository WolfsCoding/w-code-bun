import { expect, test } from "bun:test";
import { join } from "node:path";
import { appearances, contrast, library, parseColor, paletteLook } from "../../../packages/themes";
import { paletteVars } from "./palette";

const between = (a: string, b: string) => contrast(parseColor(a)!, parseColor(b)!);

test("the label on a primary button is readable in every library theme, hovered or not", () => {
  for (const theme of library({}))
    for (const mode of appearances) {
      const palette = theme[mode];
      if (!palette) continue;
      const vars = paletteVars(paletteLook(palette)) as Record<string, string>;
      for (const fill of ["--t-accent", "--t-accent-hover"])
        expect(
          between(vars[fill], vars["--t-accentForeground"]),
          [theme.id, mode, fill].join(" "),
        ).toBeGreaterThanOrEqual(4.5);
    }
});

test("the native looks keep a white label readable on their primary color", async () => {
  const css = await Bun.file(join(import.meta.dir, "../style.css")).text();
  const fills = [...css.matchAll(/--button(?:-hover)?: (#[\da-f]{6});/g)].map(([, fill]) => fill);
  expect(fills).toHaveLength(4);
  for (const fill of fills) expect(between(fill, "#ffffff"), fill).toBeGreaterThanOrEqual(4.5);
});
