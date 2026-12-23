import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Workspace } from "./index";

const windows = process.platform === "win32";
let folder: string;
let root: string;
beforeEach(async () => {
  folder = await realpath(await mkdtemp(join(tmpdir(), "wcb-locate-")));
  root = join(folder, "orbit");
  await mkdir(join(root, "src/deep"), { recursive: true });
  await Bun.write(join(root, "src/Main.ts"), "");
  await Bun.write(join(root, "src/deep/a.ts"), "");
  await Bun.write(join(folder, "secret.txt"), "");
});
afterEach(() => rm(folder, { recursive: true, force: true }));

test("finds the files a shell names, from its folder and from the root", () => {
  const workspace = new Workspace(root);
  expect(
    workspace.locateFiles([
      "src/Main.ts",
      "./src/deep/../Main.ts",
      join(root, "src/Main.ts"),
      "src",
      "no.ts",
    ]),
  ).toEqual(["src/Main.ts", "src/Main.ts", "src/Main.ts", null, null]);
  expect(workspace.locateFiles(["a.ts", "../Main.ts", "src/Main.ts"], [join(root, "src/deep")])).toEqual(
    ["src/deep/a.ts", "src/Main.ts", "src/Main.ts"],
  );
});
test("names nothing outside the workspace, through a link either", async () => {
  await symlink(folder, join(root, "link"), windows ? "junction" : "dir");
  const workspace = new Workspace(root);
  const outside = [
    "../secret.txt",
    join(folder, "secret.txt"),
    "link/secret.txt",
    "//host.invalid/share/a.ts",
  ];
  expect(workspace.locateFiles(outside, ["..", "\\\\host.invalid\\share"])).toEqual(
    outside.map(() => null),
  );
  expect(() => workspace.locateFiles(Array(101).fill("a"))).toThrow();
  expect(() => workspace.locateFiles([1] as unknown as string[])).toThrow();
});
test.if(windows)("reads the paths of Git Bash and WSL, and finds the spelling on disk", () => {
  const workspace = new Workspace(root);
  const posix = root.replaceAll("\\", "/").replace(/^([A-Z]):/, (_, drive) => "/" + drive.toLowerCase());
  expect(workspace.locateFiles([posix + "/src/Main.ts", "/mnt" + posix + "/SRC/main.TS"])).toEqual([
    "src/Main.ts",
    "src/Main.ts",
  ]);
  expect(workspace.locateFiles(["a.ts"], [posix + "/src/deep"])).toEqual(["src/deep/a.ts"]);
});
