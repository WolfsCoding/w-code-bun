import { deflateRawSync } from "node:zlib";

/** A ZIP archive with these files, in their order. */
export function zip(files: Record<string, string | Uint8Array>) {
  const parts: Buffer[] = [];
  const list: Buffer[] = [];
  let at = 0;
  for (const [path, content] of Object.entries(files)) {
    const data = Buffer.from(content);
    const packed = deflateRawSync(data);
    const name = Buffer.from(path);
    const head = Buffer.alloc(26);
    head.writeUInt16LE(20);
    head.writeUInt16LE(0x800, 2);
    head.writeUInt16LE(8, 4);
    // 24 December 2026, 10:30
    head.writeUInt16LE((10 << 11) | (30 << 5), 6);
    head.writeUInt16LE((46 << 9) | (12 << 5) | 24, 8);
    head.writeUInt32LE(Bun.hash.crc32(data), 10);
    head.writeUInt32LE(packed.length, 14);
    head.writeUInt32LE(data.length, 18);
    head.writeUInt16LE(name.length, 22);
    const place = Buffer.alloc(14);
    place.writeUInt32LE(at, 10);
    parts.push(Buffer.from("PK\x03\x04"), head, name, packed);
    list.push(Buffer.from("PK\x01\x02\x14\x00", "latin1"), head, place, name);
    at += 30 + name.length + packed.length;
  }
  const directory = Buffer.concat(list);
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06");
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(at, 16);
  return new Uint8Array(Buffer.concat([...parts, directory, end]));
}
