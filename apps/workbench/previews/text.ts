const names = {
  "utf-8": "UTF-8",
  "utf-16le": "UTF-16 LE",
  "utf-16be": "UTF-16 BE",
  "windows-1252": "Windows-1252",
  "windows-1251": "Windows-1251",
  shift_jis: "Shift JIS",
  gb18030: "GB 18030",
  "euc-kr": "EUC-KR",
};
type Encoding = keyof typeof names;

/** Files from before UTF-8 don't name their encoding. Each one leaves its own traces in the bytes. */
function olderEncoding(bytes: Uint8Array): Encoding {
  const from = bytes.findIndex((byte) => byte > 127);
  const sample = bytes.subarray(from, from + 64 * 1024);
  let high = 0,
    lowercase = 0,
    runs = 0,
    single = 0;
  for (let i = 0; i < sample.length; i++) {
    if (sample[i] < 128) continue;
    high++;
    if (sample[i] >= 0xe0) lowercase++;
    if (sample[i - 1] > 127) continue;
    runs++;
    if (!(sample[i + 1] > 127)) single++;
  }
  // The first bytes of the characters, if these are the two-byte ones of East Asia.
  const leads: number[] = [];
  for (let i = 0; i < sample.length; i++)
    if (sample[i] > 127 && sample[i + 1] >= 0x40) leads.push(sample[i++]);
  const share = (low: number, end: number, among = leads) =>
    among.filter((lead) => lead >= low && lead <= end).length / (among.length || 1);
  // Kana start with one of two bytes.
  if (share(0x82, 0x83) > 0.2) return "shift_jis";
  // The accents and umlauts of Western Europe stand between plain letters.
  if (single * 2 > runs) return "windows-1252";
  if (lowercase > high * 0.6) return "windows-1251";
  // Hangul fills the first half of the range that Chinese characters use all of.
  const characters = leads.filter((lead) => lead >= 0xb0);
  return share(0xb0, 0xc8, characters) > 0.9 ? "euc-kr" : "gb18030";
}
const isBinary = (start: Uint8Array) =>
  start.includes(0) ||
  start.filter((byte) => byte < 32 && ![9, 10, 12, 13, 27].includes(byte)).length * 50 > start.length;

/** Reads a file as text, or returns nothing when it isn't text. It may end within a character. */
export function decodeText(bytes: Uint8Array) {
  const read = (encoding: Encoding, fatal = false) => ({
    text: new TextDecoder(encoding, { fatal }).decode(bytes, { stream: true }),
    encoding: names[encoding],
  });
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return read("utf-16le");
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return read("utf-16be");
  if (isBinary(bytes.subarray(0, 8000))) return;
  try {
    return read("utf-8", true);
  } catch {
    return read(olderEncoding(bytes));
  }
}

/** Longer lines go on in the next row, so that one line cannot hold a whole file. */
export const rowLength = 2000;

/** Where the rows of a text start, and the number of the line each one begins or 0. */
export function textRows(text: string) {
  const starts: number[] = [];
  const lines: number[] = [];
  let longest = 0;
  let line = 0;
  for (let from = 0; from <= text.length;) {
    const next = text.indexOf("\n", from);
    const end = next < 0 ? text.length : next;
    line++;
    for (let at = from; at === from || at < end; at += rowLength) {
      starts.push(at);
      lines.push(at === from ? line : 0);
      longest = Math.max(longest, Math.min(rowLength, end - at));
    }
    from = end + 1;
  }
  const row = (i: number) =>
    text.slice(starts[i], (starts[i + 1] ?? text.length + 1) - (lines[i + 1] === 0 ? 0 : 1));
  return { starts, lines, longest, count: line, row: (i: number) => row(i).replace(/\r$/, "") };
}
