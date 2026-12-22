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
  expect(toggle("", "x.css", 0, 0)).toMatchObject({ text: "/*  */", selection: caret(3) });
});

test("a script or a style sheet inside a page is commented in its own language", () => {
  const page = "<p>a</p>\n<script>\n  go();\n</script>\n<STYLE>\n  b { }\n</STYLE>\n<p>c</p>";
  const at = (part: string) => page.indexOf(part);
  const on = (part: string) => toggle(page, "page.html", at(part), at(part)).text;
  expect(on("go")).toBe(page.replace("go();", "// go();"));
  expect(on("b {")).toBe(page.replace("b { }", "/* b { } */"));
  expect(on("<script")).toBe(page.replace("<script>", "<!-- <script> -->"));
  expect(on("<p>c")).toBe(page.replace("<p>c</p>", "<!-- <p>c</p> -->"));
  expect(on("<p>a")).toBe(page.replace("<p>a</p>", "<!-- <p>a</p> -->"));
});

test("a line that holds a block comment gets only its code wrapped, so no comment ends early", () => {
  const css = toggle("/* a */ b /* c */", "x.css");
  expect(css.text).toBe("/* a */ /* b */ /* c */");
  expect([...css.replacements!]).toEqual([8, 0, 3, 9, 0, 3]);
  expect(toggle(css.text, "x.css").text).toBe("a b c");
  const html = "  <p>one</p> <!-- two -->\n    <p>three</p>\n  <!-- four -->";
  const commented = toggle(html, "page.html");
  expect(commented.text).toBe(
    "  <!-- <p>one</p> --> <!-- two -->\n  <!--   <p>three</p> -->\n  <!-- four -->",
  );
  expect(toggle(commented.text, "page.html").text).toBe("  <p>one</p> two\n    <p>three</p>\n  four");
  // A comment that goes on in the next line stays as it is.
  expect(toggle("a /* b", "x.css").text).toBe("/* a */ /* b");
  expect(toggle("/* b", "x.css").text).toBe("/* b");
  expect(toggle("a // b", "x.ts").text).toBe("// a // b");
});
