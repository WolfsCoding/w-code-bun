import { existsSync, readdirSync, statSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import type { OpenTarget, Place } from "@w-code/contracts/open";
import { isShim } from "@w-code/agents/process";

// Adapted from T3 Code: packages/contracts/src/editor.ts, packages/shared/src/editor.ts and
// apps/server/src/process/externalLauncher.ts.

/** How an editor is told where the cursor goes: `file:3:5`, `--goto file:3:5` or `--line 3`. */
type Style = "path" | "goto" | "line";
type Editor = {
  id: string;
  label: string;
  style: Style;
  commands: string[];
  args?: string[];
  /** Its folders on Windows and its bundles on macOS, when they are not named like the label. */
  installs?: string[];
};
const code = (id: string, label: string, command: string, more: Partial<Editor> = {}): Editor => ({
  ...{ id, label, style: "goto", commands: [command] },
  ...more,
});
const jetbrains = (id: string, label: string, ...installs: string[]): Editor => ({
  ...{ id, label, style: "line", commands: [id], installs: [label, ...installs] },
});
const editors: Editor[] = [
  // Files and folders go to the IDE even when Cursor's Agents window is in front.
  code("cursor", "Cursor", "cursor", { args: ["--classic"] }),
  code("trae", "Trae", "trae"),
  code("kiro", "Kiro", "kiro"),
  code("vscode", "VS Code", "code", { installs: ["Microsoft VS Code", "Visual Studio Code"] }),
  code("vscode-insiders", "VS Code Insiders", "code-insiders", {
    installs: ["Microsoft VS Code Insiders", "Visual Studio Code - Insiders"],
  }),
  code("vscodium", "VSCodium", "codium"),
  {
    ...{ id: "zed", label: "Zed", style: "path" },
    // OpenZFS has a `zed` too, and Linux packages of the editor leave it that name.
    commands: process.platform === "linux" ? ["zeditor"] : ["zed"],
  },
  code("antigravity", "Antigravity", "antigravity-ide", { installs: ["Antigravity IDE"] }),
  code("devin", "Devin", "devin-desktop"),
  jetbrains("idea", "IntelliJ IDEA"),
  jetbrains("aqua", "Aqua"),
  jetbrains("clion", "CLion"),
  jetbrains("datagrip", "DataGrip"),
  jetbrains("dataspell", "DataSpell"),
  jetbrains("goland", "GoLand"),
  jetbrains("phpstorm", "PhpStorm"),
  jetbrains("pycharm", "PyCharm"),
  jetbrains("rider", "Rider", "JetBrains Rider"),
  jetbrains("rubymine", "RubyMine"),
  jetbrains("rustrover", "RustRover"),
  jetbrains("webstorm", "WebStorm"),
];

type Env = Record<string, string | undefined>;
function entries(folder: string) {
  try {
    return readdirSync(folder);
  } catch {
    return [];
  }
}
const firstFile = (paths: string[]) => paths.find((path) => existsSync(path));

/** The folders a Windows installer puts this editor in, older versions after newer ones. */
function windowsInstalls({ label, installs = [label], style }: Editor, env: Env) {
  const roots = [
    env.LOCALAPPDATA && join(env.LOCALAPPDATA, "Programs"),
    env.ProgramFiles ?? env.PROGRAMFILES,
    env["ProgramFiles(x86)"],
  ].filter((root) => !!root) as string[];
  if (style !== "line") return roots.flatMap((root) => installs.map((name) => join(root, name)));
  return roots
    .flatMap((root) => [root, join(root, "JetBrains")])
    .flatMap((root) =>
      entries(root)
        .filter((name) => installs.some((known) => name === known || name.startsWith(known + " ")))
        .sort((a, b) => b.localeCompare(a, "en", { numeric: true }))
        .map((name) => join(root, name)),
    );
}
/**
 * The program in an install folder. The `.cmd` files next to it are for a console, and cmd.exe
 * would read some file names as commands.
 */
function windowsProgram(folder: string, { commands: [command], label, style }: Editor) {
  if (style === "line")
    return firstFile([`${command}64.exe`, `${command}.exe`].map((name) => join(folder, "bin", name)));
  const names = { code: "Code", "code-insiders": "Code - Insiders" };
  const name = names[command as keyof typeof names] ?? label;
  return firstFile([join(folder, name + ".exe"), join(folder, "bin", name + ".exe")]);
}
function findOnWindows(editor: Editor, env: Env) {
  const PATH = env.PATH ?? env.Path ?? "";
  const found = editor.commands.map((name) => Bun.which(name, { PATH })).find((path) => !!path);
  if (found && !isShim(found)) return found;
  if (found) {
    // `<install>/bin/code.cmd`, or `<install>/resources/app/bin/cursor.cmd`.
    const bin = dirname(found);
    for (const install of [dirname(bin), join(bin, "../../..")]) {
      const program = windowsProgram(install, editor);
      if (program) return program;
    }
    return found;
  }
  for (const folder of windowsInstalls(editor, env)) {
    const program = windowsProgram(folder, editor);
    if (program) return program;
  }
  // JetBrains Toolbox keeps a script for each app it installed, wherever that is.
  if (editor.style === "line" && env.LOCALAPPDATA)
    return firstFile([join(env.LOCALAPPDATA, "JetBrains/Toolbox/scripts", editor.commands[0] + ".cmd")]);
}
function findOnMac({ label, installs = [label], commands: [command], id, style }: Editor, env: Env) {
  const inside =
    style === "goto"
      ? [`Resources/app/bin/${command}`, "Resources/app/bin/code"]
      : ["MacOS/" + (id === "zed" ? "cli" : command)];
  return firstFile(
    [join(env.HOME ?? "/", "Applications"), "/Applications"].flatMap((root) =>
      installs.flatMap((name) => inside.map((path) => join(root, name + ".app/Contents", path))),
    ),
  );
}
function find(editor: Editor, env: Env) {
  if (process.platform === "win32") return findOnWindows(editor, env);
  const PATH = [env.PATH, "/usr/local/bin", "/snap/bin", join(env.HOME ?? "/", ".local/bin")]
    .filter(Boolean)
    .join(delimiter);
  const named = editor.commands.map((name) => Bun.which(name, { PATH })).find((path) => !!path);
  return process.platform === "darwin" ? (findOnMac(editor, env) ?? named) : named;
}

/** What to start an editor with so that it shows `path`, a full path. */
export function editorArgs(
  id: string,
  path: string,
  { root, folder, place }: { root: string; folder: boolean; place?: Place },
) {
  const editor = editors.find((item) => item.id === id);
  if (!editor) throw Error("Unknown editor");
  const { style, args = [] } = editor;
  const at = place && !folder ? [place.line, place.column].filter(Boolean).join(":") : "";
  // These editors read `name:3` as line 3 of `name`, so such a name goes without a line.
  const exact = !at || /:\d+(?=:|$)/.test(path);
  if (style === "goto") {
    // Without this, a folder can replace the project in the window that was used last.
    if (folder) return [...args, "--new-window", path];
    return exact ? [...args, path] : [...args, "--goto", `${path}:${at}`];
  }
  if (style === "path") return [...args, exact ? path : `${path}:${at}`];
  if (!place || folder) return [...args, path];
  // JetBrains counts columns from 0, and opens the file in the project it is given first.
  const column = place.column ? ["--column", String(place.column - 1)] : [];
  return [...args, root, "--line", String(place.line), ...column, path];
}

export type Launcher = {
  /** The editors found on this computer. */
  editors: () => OpenTarget[];
  open: (id: string, path: string, root: string, place?: Place) => Promise<void>;
  /** Opens a file with the app the system has for it, and a folder in the file manager. */
  openDefault: (path: string) => boolean;
};

export function launcher(openDefault: Launcher["openDefault"], env: Env = process.env): Launcher {
  let found: { at: number; programs: Map<string, string> } | undefined;
  function programs() {
    // An editor installed while the app runs shows up without a restart.
    if (!found || Date.now() - found.at > 60_000)
      found = {
        at: Date.now(),
        programs: new Map(
          editors.flatMap((editor) => {
            const program = find(editor, env);
            return program ? [[editor.id, program] as const] : [];
          }),
        ),
      };
    return found.programs;
  }
  return {
    openDefault,
    editors: () =>
      editors.filter(({ id }) => programs().has(id)).map(({ id, label }) => ({ id, label })),
    async open(id, path, root, place) {
      const program = programs().get(id);
      const label = editors.find((editor) => editor.id === id)?.label;
      if (!program || !label) throw Error("This editor is not installed.");
      const args = editorArgs(id, path, { root, folder: statSync(path).isDirectory(), place });
      const shim = isShim(program);
      let child;
      try {
        // Bun refuses arguments that cmd.exe would act on.
        child = Bun.spawn([program, ...args], {
          cwd: root,
          env,
          stdio: ["ignore", "ignore", "ignore"],
          detached: true,
          windowsHide: shim,
        });
      } catch (error) {
        found = undefined;
        if (shim && (error as { code?: string }).code === "ERR_INVALID_ARG_VALUE")
          throw Error(`${label} cannot be given a path with these characters.`);
        throw Error(`${label} could not be started.`);
      }
      child.unref();
      // An editor that runs already takes the file and ends. One that starts now stays.
      const code = await Promise.race([child.exited, Bun.sleep(1500)]);
      if (code) throw Error(`${label} could not open this. It ended with code ${code}.`);
    },
  };
}
