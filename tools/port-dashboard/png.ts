import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";

export function pngSize(path: string) {
  const bytes = readFileSync(path).subarray(16, 24);
  return [bytes.readUInt32BE(0), bytes.readUInt32BE(4)] as const;
}
function chunks(bytes: Buffer, kind: string) {
  const found: Buffer[] = [];
  for (let at = 8; at < bytes.length;) {
    const length = bytes.readUInt32BE(at);
    if (bytes.toString("latin1", at + 4, at + 8) === kind)
      found.push(bytes.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  return found;
}
// WebView2 captures taken without --force-color-profile=srgb embed the display profile.
export function hasColorProfile(path: string) {
  return chunks(readFileSync(path), "iCCP").length > 0;
}

// 8-bit RGB or RGBA without interlacing, the format the capture scripts write. Stored values, no colour management.
export function readPng(path: string) {
  const bytes = readFileSync(path);
  const [width, height] = [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  const [depth, type, , , interlace] = bytes.subarray(24, 29);
  if (depth !== 8 || interlace || (type !== 2 && type !== 6)) throw Error("Unsupported PNG " + path);
  const raw = inflateSync(Buffer.concat(chunks(bytes, "IDAT")));
  const channels = type === 6 ? 4 : 3;
  const stride = width * channels;
  const rgb = new Uint8Array(width * height * 3);
  let previous = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    if (filter > 4) throw Error("Invalid PNG filter in " + path);
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const row = new Uint8Array(stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? row[x - channels] : 0;
      const b = previous[x];
      const c = x >= channels ? previous[x - channels] : 0;
      const p = a + b - c;
      const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
      const paeth = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      row[x] = line[x] + [0, a, b, (a + b) >> 1, paeth][filter];
    }
    for (let x = 0; x < width; x++)
      rgb.set(row.subarray(x * channels, x * channels + 3), (y * width + x) * 3);
    previous = row;
  }
  return { width, height, rgb };
}

// Same rule as the manager's score.ts: a pixel differs when any channel moves by more than 12.
export function differing(
  left: ReturnType<typeof readPng>,
  right: ReturnType<typeof readPng>,
  [x, y, w, h]: readonly number[],
) {
  let changed = 0;
  for (let row = y; row < y + h; row++)
    for (let col = x; col < x + w; col++) {
      const p = (row * left.width + col) * 3;
      if (
        Math.max(
          Math.abs(left.rgb[p] - right.rgb[p]),
          Math.abs(left.rgb[p + 1] - right.rgb[p + 1]),
          Math.abs(left.rgb[p + 2] - right.rgb[p + 2]),
        ) > 12
      )
        changed++;
    }
  return { changed, percent: ((100 * changed) / (w * h)).toFixed(2) };
}
