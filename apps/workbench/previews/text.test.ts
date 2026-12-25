import { expect, test } from "bun:test";
import { decodeText, rowLength, textRows } from "./text";

const hex = (text: string) => Uint8Array.from(Buffer.from(text.replaceAll(" ", ""), "hex"));

test("text in older encodings is read as what it is", () => {
  const cases = {
    "UTF-8": ["4772c3b6c39f65", "Größe"],
    "UTF-16 LE": ["fffe 4700 f600 0a00", "Gö\n"],
    "UTF-16 BE": ["feff 0047 00f6 000a", "Gö\n"],
    "Windows-1252": [
      "4772f6df65206ef6746967206bf66e6e746520fc62657220e974e92080",
      "Größe nötig könnte über été €",
    ],
    "Windows-1251": ["cff0e8e2e5f220ecb8f0", "Привет мёр"],
    "Shift JIS": ["82b182f182c982bf82cd814190a28a45", "こんにちは、世界"],
    "GB 18030": ["c4e3bac3cac0bde7a3acced2c3c7d4dad5e2c0ef", "你好世界，我们在这里"],
    "EUC-KR": ["c7d1b1dbc0bb20beb9b4cfb4d92e20bec8b3e7c7cfbcbcbfe4", "한글을 씁니다. 안녕하세요"],
  };
  for (const [encoding, [bytes, text]] of Object.entries(cases))
    expect(decodeText(hex(bytes))).toEqual({ encoding, text });
});
test("a file cut within a character stays UTF-8, and a program is no text", () => {
  expect(decodeText(hex("47c3b6c3"))).toEqual({ encoding: "UTF-8", text: "Gö" });
  expect(decodeText(hex("4d5a900003000000"))).toBeUndefined();
  expect(
    decodeText(crypto.getRandomValues(new Uint8Array(4000)).map((byte) => byte || 1)),
  ).toBeUndefined();
  expect(decodeText(new Uint8Array())).toEqual({ encoding: "UTF-8", text: "" });
});
test("rows follow lines, and a long line goes on without a new number", () => {
  const long = "x".repeat(rowLength) + "tail";
  const rows = textRows(`one\r\n\n${long}\nlast\n`);
  expect(rows.lines).toEqual([1, 2, 3, 0, 4, 5]);
  expect(rows.lines.map((_, i) => rows.row(i))).toEqual([
    "one",
    "",
    "x".repeat(rowLength),
    "tail",
    "last",
    "",
  ]);
  expect(rows.count).toBe(5);
  const whole = textRows("y".repeat(rowLength * 2));
  expect(whole.lines).toEqual([1, 0]);
  expect(whole.row(1)).toBe("y".repeat(rowLength));
});
