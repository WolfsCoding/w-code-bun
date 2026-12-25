import type { PreviewFile } from "../../../../packages/protocol";

const block = 256 * 1024;

/** The bytes of a file, read where they are needed, so a large one never loads as a whole. */
export type Source = { size: number; read: (start: number, end: number) => Promise<Uint8Array> };

export const bytesSource = (bytes: Uint8Array): Source => ({
  size: bytes.length,
  read: async (start, end) => bytes.subarray(start, end),
});

export function fileSource({ url, size }: PreviewFile, signal: AbortSignal): Source {
  const blocks = new Map<number, Promise<Uint8Array>>();
  async function load(start: number, end: number) {
    const response = await fetch(url, { headers: { range: `bytes=${start}-${end - 1}` }, signal });
    if (!response.ok) throw Error("This file could not be read.");
    return new Uint8Array(await response.arrayBuffer());
  }
  return {
    size,
    async read(start, until) {
      const end = Math.min(until, size);
      if (start >= end) return new Uint8Array();
      const index = Math.floor(start / block);
      if (end > (index + 1) * block) return load(start, end);
      // Small reads tend to stand next to each other.
      let found = blocks.get(index);
      if (!found) {
        if (blocks.size > 200) blocks.clear();
        blocks.set(index, (found = load(index * block, Math.min(size, (index + 1) * block))));
      }
      return (await found).subarray(start - index * block, end - index * block);
    },
  };
}
