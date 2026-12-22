import { expect, test } from "bun:test";
import { editKey } from "./commands";
import { caret } from "./model";

const toggle = (text: string, path: string, start = 0, end = text.length) =>
  editKey(text, { start, end }, "comment", path, "  ")!;

test("a line comment uses the marker of the file's language", () => {
  expect(toggle("  a\n  b", "x.ts").text).toBe("  // a\n  // b");
  expect(toggle("  // a\n  // b", "x.ts").text).toBe("  a\n  b");
  expect(toggle("a", "x.py").text).toBe("# a");
  expect(toggle("a", "x.sql").text).toBe("-- a");
  expect(toggle("a", "x.unknown").text).toBe("// a");
});

test("a language with block comments only wraps each line, and unwraps it again", () => {
  const html = "<main>\n  <p>one</p>\n\n  <p>two</p>  \n</main>";
  const commented = toggle(html, "page.html", html.indexOf("<p>"), html.lastIndexOf("</p>"));
  expect(commented.text).toBe("<main>\n  <!-- <p>one</p> -->\n\n  <!-- <p>two</p> -->  \n</main>");
  // The edits name what went in, for views that follow along.
  expect([...commented.replacements!]).toEqual([9, 0, 5, 19, 0, 4, 23, 0, 5, 33, 0, 4]);
  const { start, end } = commented.selection;
  const restored = toggle(commented.text, "page.html", start, end);
  expect(restored.text).toBe(html);
  expect(toggle("a { }", "x.css").text).toBe("/* a { } */");
  expect(toggle("/*a { }*/", "x.css").text).toBe("a { }");
  expect(toggle("/* */", "x.css").text).toBe("");
  // Two comments on a line are not one comment to unwrap.
  expect(toggle("/* a */ b /* c */", "x.css").text).toBe("/* /* a */ b /* c */ */");
  expect(toggle("", "x.css", 0, 0)).toMatchObject({ text: "/*  */", selection: caret(3) });
});
