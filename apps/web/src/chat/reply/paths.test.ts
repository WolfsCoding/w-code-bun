import { expect, test } from "bun:test";
import { fileLink, webAddress } from "./paths";

const root = "C:\\code\\orbit";

test("an IPv6 host keeps its brackets", () => {
  expect(webAddress("http://%5B::1%5D:5173/a%5Bb%5D")).toBe("http://[::1]:5173/a%5Bb%5D");
  expect(webAddress("https://%5B::1%5D@example.test/")).toBe("https://%5B::1%5D@example.test/");
});

test("finds the file and the line of a link into the project", () => {
  const search = { named: "src/search.ts", path: "src/search.ts" };
  expect(fileLink("src/search.ts", root)).toMatchObject(search);
  expect(fileLink("./src/a%20b.ts:4:2", root)).toEqual({
    named: "./src/a b.ts",
    path: "src/a b.ts",
    line: 4,
  });
  expect(fileLink("src/search.ts#L12-L20", root)).toEqual({ ...search, line: 12 });
  expect(fileLink("c:/Code/orbit/src/search.ts:3", root)).toMatchObject({
    path: "src/search.ts",
    line: 3,
  });
  expect(fileLink("file:///C:/code/orbit/src/search.ts", root)?.path).toBe("src/search.ts");
});

test("keeps the name of a file outside the project", () => {
  for (const named of ["D:\\notes\\plan.md", "../other/plan.md", "~/plan.md", "/c/notes/plan.md"])
    expect(fileLink(named + ":7", root)).toEqual({ named, path: undefined, line: 7 });
  expect(fileLink("file:///D:/plan.md", root)?.named).toBe("D:/plan.md");
  expect(fileLink("/etc/hosts", "/home/a/orbit")?.named).toBe("/etc/hosts");
  expect(fileLink("file:///etc/hosts", "/home/a/orbit")?.named).toBe("/etc/hosts");
});

test("leaves servers, scripts and folders alone", () => {
  for (const href of [
    "\\\\server\\share\\a.md",
    "//server/share/a.md",
    "file://server/share/a.md",
    "file:////server/share/a.md",
    "javascript:alert(1)",
    "mailto:a@example.com",
    "/api/users",
    "C:\\notes\\",
    "%zz",
    "",
  ])
    expect(fileLink(href, root)).toBeUndefined();
});
