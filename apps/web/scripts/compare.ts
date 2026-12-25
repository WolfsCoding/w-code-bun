import { chromium } from "playwright";
import { repoPath } from "@w-code/testing/repo";

// Fixed Orbit fixture coordinates in the 1550 x 824 W Midnight capture.
const regions = {
  viewport: [0, 0, 1550, 824],
  title: [0, 0, 1550, 44],
  threads: [4, 44, 322, 752],
  editor: [330, 86, 663, 710],
  tabs: [330, 44, 663, 42],
  chat: [997, 44, 509, 603],
  composer: [1010, 647, 482, 102],
  rail: [1506, 44, 44, 752],
  footer: [0, 796, 1550, 28],
} as const;

const [
  candidate = repoPath("docs/images/workbench.png"),
  reference = repoPath("docs/images/w-code-current.png"),
] = Bun.argv.slice(2);
const urls = await Promise.all(
  [reference, candidate].map(
    async (path) =>
      "data:image/png;base64," + Buffer.from(await Bun.file(path).arrayBuffer()).toString("base64"),
  ),
);
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  const results = await page.evaluate(
    async ({ urls, regions }) => {
      const [, , width, height] = regions.viewport;
      const pixels = await Promise.all(
        urls.map(async (url) => {
          const image = new Image();
          image.src = url;
          await image.decode();
          if (image.width !== width || image.height !== height)
            throw Error("Expected a 1550 x 824 capture");
          const canvas = new OffscreenCanvas(width, height);
          const context = canvas.getContext("2d")!;
          context.drawImage(image, 0, 0);
          return context.getImageData(0, 0, width, height).data;
        }),
      );
      const a = pixels[0]!,
        b = pixels[1]!;
      return Object.entries(regions).map(([name, [x, y, w, h]]) => {
        let changed = 0;
        for (let row = y; row < y + h; row++) {
          for (let col = x; col < x + w; col++) {
            const i = (row * width + col) * 4;
            for (let channel = i; channel < i + 3; channel++) {
              if (Math.abs(a[channel]! - b[channel]!) > 12) {
                changed++;
                break;
              }
            }
          }
        }
        return { name, changed, percent: ((100 * changed) / (w * h)).toFixed(2) };
      });
    },
    { urls, regions },
  );
  console.table(results);
} finally {
  await browser.close();
}
