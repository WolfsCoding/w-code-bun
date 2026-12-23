import { expect, test } from "bun:test";
import { firstPart, frontMatter, resolveLink, siblingUrl, slug } from "./links";

test("links are read from the folder of the file and stay in the workspace", () => {
  const at = (href: string) => resolveLink("docs/my notes/a.md", href);
  expect(at("b.md")).toEqual({ path: "docs/my notes/b.md", line: undefined });
  expect(at("../c%20d.ts#L12-L20")).toEqual({ path: "docs/c d.ts", line: 12 });
  expect(at("/src/x.ts?raw=1")?.path).toBe("src/x.ts");
  expect(at("../../../../etc/passwd")?.path).toBe("etc/passwd");
  for (const href of [
    "https://a.dev",
    "//a.dev/x",
    "javascript:alert(1)",
    "mailto:a@b.c",
    "file:///c:/x",
    "%ff",
  ])
    expect(at(href)).toBeUndefined();
});
test("an image next to a file keeps the address of its workspace", () => {
  expect(siblingUrl("http://127.0.0.1:1/key/docs/a.md?v=3", "docs/b c.png")).toBe(
    "http://127.0.0.1:1/key/docs/b%20c.png",
  );
});
test("headings get the anchors GitHub gives them", () => {
  const seen = new Map<string, number>();
  const all = ["Set up & run", "Über `uns`!", "Set up & run", "a_b-c"].map((text) => slug(text, seen));
  expect(all).toEqual(["set-up--run", "über-uns", "set-up--run-1", "a_b-c"]);
});
test("front matter is split off and long text ends with a paragraph", () => {
  expect(frontMatter("---\ntitle: A\n---\n# B")).toEqual({ data: "title: A", body: "# B" });
  expect(frontMatter("# A\n\n---\nb\n---\n")).toEqual({ data: undefined, body: "# A\n\n---\nb\n---\n" });
  expect(firstPart("aaaa\n\nbbbb\n\ncccc", 12)).toBe("aaaa\n\nbbbb");
  expect(firstPart("a".repeat(20), 12)).toHaveLength(12);
  expect(firstPart("short", 12)).toBe("short");
});
