// Writes H.264 without compressing it, so a stand-in for a device can send video that any decoder plays.

function bits() {
  let done = "";
  const u = (value: number, length: number) => {
    done += value.toString(2).padStart(length, "0");
  };
  return {
    u,
    ue(value: number) {
      const code = (value + 1).toString(2);
      done += "0".repeat(code.length - 1) + code;
    },
    bytes: () =>
      Buffer.from(done.match(/.{1,8}/g)!.map((byte) => Number.parseInt(byte.padEnd(8, "0"), 2))),
  };
}
/** A unit with its start code. Three zero bytes in a row would look like the next start code. */
function unit(type: number, body: Uint8Array) {
  const out = Buffer.alloc(5 + Math.ceil(body.length * 1.5));
  let at = out.writeUInt8(type, out.writeUInt32BE(1));
  let zeros = 0;
  for (const byte of body) {
    if (zeros === 2 && byte <= 3) {
      out[at++] = 3;
      zeros = 0;
    }
    out[at++] = byte;
    zeros = byte ? 0 : zeros + 1;
  }
  return out.subarray(0, at);
}

/** What a decoder needs before the first picture. Both sides are multiples of 16. */
export function configUnits(width: number, height: number) {
  const sps = bits();
  sps.u(0x42c01f, 24);
  sps.ue(0);
  sps.ue(0);
  sps.ue(2);
  sps.ue(1);
  sps.u(0, 1);
  sps.ue(width / 16 - 1);
  sps.ue(height / 16 - 1);
  sps.u(0b11001, 5);
  const pps = bits();
  pps.ue(0);
  pps.ue(0);
  pps.u(0, 2);
  pps.ue(0);
  pps.ue(0);
  pps.ue(0);
  pps.u(0, 3);
  pps.ue(0);
  pps.ue(0);
  pps.ue(0);
  pps.u(0b1001, 4);
  return Buffer.concat([unit(0x67, sps.bytes()), unit(0x68, pps.bytes())]);
}

/** One picture from its 0xRRGGBB pixels. `index` counts from the last one that needs none before it. */
export function pictureUnit(rgb: Uint32Array, width: number, height: number, index: number) {
  const key = index === 0;
  const head = bits();
  head.ue(0);
  head.ue(7);
  head.ue(0);
  head.u(index % 16, 4);
  if (key) head.ue(0);
  head.u(0, key ? 2 : 1);
  head.ue(0);
  head.ue(1);
  head.ue(25);
  const start = head.bytes();
  const out = Buffer.alloc(start.length + (width * height * 3) / 2 + (width * height) / 128);
  let at = start.copy(out);
  const mix = (pixel: number, r: number, g: number, b: number, base: number) =>
    Math.round(base + (r * (pixel >> 16) + g * ((pixel >> 8) & 255) + b * (pixel & 255)) / 255);
  for (let top = 0; top < height; top += 16)
    for (let left = 0; left < width; left += 16) {
      if (top || left) {
        out[at++] = 0x0d;
        out[at++] = 0;
      }
      for (let y = top; y < top + 16; y++)
        for (let x = left; x < left + 16; x++) out[at++] = mix(rgb[y * width + x], 65.5, 128.6, 25, 16);
      for (const [r, g, b] of [
        [-37.8, -74.2, 112],
        [112, -93.8, -18.2],
      ])
        for (let y = top; y < top + 16; y += 2)
          for (let x = left; x < left + 16; x += 2) out[at++] = mix(rgb[y * width + x], r, g, b, 128);
    }
  out[at++] = 0x80;
  return unit(key ? 0x65 : 0x41, out.subarray(0, at));
}
