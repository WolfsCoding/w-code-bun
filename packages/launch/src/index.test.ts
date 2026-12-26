import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { EditorLauncher, LaunchError, editorArgs, launcher } from ".";
import { runsWhenOpened } from "@w-code/contracts/open";

const folder = mkdtempSync(join(tmpdir(), "wcb-launch-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

test("a spawn failure invalidates discovery and the next open detaches the new editor", async () => {
  let probes = 0;
  const calls: string[] = [];
  const layer = EditorLauncher.layer(
    () => true,
    {},
    {
      find: ({ id }) => (id === "vscode" ? "editor-" + ++probes : undefined),
      isDirectory: () => false,
      spawn: (program) => {
        calls.push(program);
        if (probes === 1) throw Error("moved");
        return { unref: () => calls.push("unref"), exited: Promise.resolve(0) };
      },
    },
  );
  await Effect.runPromise(
    Effect.gen(function* () {
      const service = yield* EditorLauncher;
      expect(yield* service.editors).toEqual([{ id: "vscode", label: "VS Code" }]);
      const open = service.open("vscode", "/project/file", "/project");
      expect(yield* Effect.flip(open)).toBeInstanceOf(LaunchError);
      yield* open;
      yield* service.editors;
    }).pipe(Effect.provide(layer)),
  );
  expect(calls).toEqual(["editor-1", "editor-2", "unref"]);
  expect(probes).toBe(2);
});

test("each editor gets the file, the line and the folder its own way", () => {
  const at = { root: "/p", folder: false, place: { line: 3, column: 5 } };
  expect(editorArgs("vscode", "/p/a.ts", at)).toEqual(["--goto", "/p/a.ts:3:5"]);
  expect(editorArgs("cursor", "/p/a.ts", { ...at, place: undefined })).toEqual(["--classic", "/p/a.ts"]);
  expect(editorArgs("zed", "/p/a.ts", { ...at, place: { line: 3 } })).toEqual(["/p/a.ts:3"]);
  expect(editorArgs("webstorm", "/p/a.ts", at)).toEqual([
    ...["/p", "--line", "3", "--column", "4"],
    "/p/a.ts",
  ]);
  expect(editorArgs("vscode", "/p", { ...at, folder: true })).toEqual(["--new-window", "/p"]);
  expect(editorArgs("rider", "/p", { ...at, folder: true })).toEqual(["/p"]);
  // The number is part of the name.
  expect(editorArgs("vscode", "/p/log:12", at)).toEqual(["/p/log:12"]);
  expect(() => editorArgs("notepad", "/p/a.ts", at)).toThrow("Unknown editor");
});

test("files the system would run are told apart from files it shows", () => {
  for (const path of ["setup.EXE", "a/run.js", "x.bat", "shortcut.lnk", "tool.py", "x.exe. ", "A.app"])
    expect(runsWhenOpened(path)).toBeTrue();
  for (const path of ["notes.docx", "a.ts", "data.json", "photo.png", "exe", "js/readme.md", "a.csv"])
    expect(runsWhenOpened(path)).toBeFalse();
});

test.if(process.platform === "win32")(
  "finds editors on PATH and in their install folders, and prefers the program to its script",
  async () => {
    const put = (path: string) => Bun.write(join(folder, path), "");
    await Promise.all([
      put("Programs/Microsoft VS Code/Code.exe"),
      put("Programs/Microsoft VS Code/bin/code.cmd"),
      put("Files/JetBrains/WebStorm 2025.1/bin/webstorm64.exe"),
      put("Files/JetBrains/WebStorm 2026.3/bin/webstorm64.exe"),
      put("Files/JetBrains/WebStormy/bin/webstorm64.exe"),
      put("JetBrains/Toolbox/scripts/rider.cmd"),
    ]);
    const apps = launcher(() => true, {
      PATH: join(folder, "Programs/Microsoft VS Code/bin"),
      LOCALAPPDATA: folder,
      ProgramFiles: join(folder, "Files"),
    });
    expect(apps.editors()).toEqual([
      { id: "vscode", label: "VS Code" },
      { id: "rider", label: "Rider" },
      { id: "webstorm", label: "WebStorm" },
    ]);
    // None of them is a program, so the start fails and says so.
    await expect(apps.open("webstorm", folder, folder)).rejects.toThrow(
      "WebStorm could not be started.",
    );
    await expect(apps.open("zed", folder, folder)).rejects.toThrow("not installed");
  },
);

test.if(process.platform === "win32")(
  "a script starts with the file, and a name that cmd.exe would act on is refused",
  async () => {
    const root = join(folder, "my project");
    const scripts = join(folder, "Local/JetBrains/Toolbox/scripts");
    mkdirSync(root);
    await Bun.write(join(root, "a & b.ts"), "");
    await Bun.write(join(root, "a b.ts"), "");
    await Bun.write(join(scripts, "rider.cmd"), '@echo off\r\necho %*>"%~dp0out.txt"\r\nexit /b 0\r\n');
    await Bun.write(join(scripts, "goland.cmd"), "@exit /b 3\r\n");
    const apps = launcher(() => true, { ...process.env, PATH: "", LOCALAPPDATA: join(folder, "Local") });
    await apps.open("rider", join(root, "a b.ts"), root, { line: 2 });
    expect((await Bun.file(join(scripts, "out.txt")).text()).trim()).toBe(
      `"${root}" --line 2 "${join(root, "a b.ts")}"`,
    );
    await expect(apps.open("rider", join(root, "a & b.ts"), root)).rejects.toThrow("these characters");
    await expect(apps.open("goland", root, root)).rejects.toThrow("ended with code 3");
  },
);
