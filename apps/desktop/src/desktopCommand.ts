import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, join, resolve } from "node:path";
import type { CliCommandState, Methods } from "@w-code/contracts";

const windows = process.platform === "win32";
const normalize = (path: string) => (windows ? resolve(path).toLowerCase() : resolve(path));
const shellQuote = (text: string) => "'" + text.replaceAll("'", "'\\''") + "'";

async function windowsPath(folder: string, add: boolean) {
  // Read the persistent user PATH, since the current process may predate a change.
  const script = `
    $ErrorActionPreference = 'Stop'
    [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
    $path = [string][Environment]::GetEnvironmentVariable('Path', 'User')
    if ($env:WCB_ADD_BIN -eq '1' -and ($path -split ';') -notcontains $env:WCB_BIN) {
      $path = ($path.TrimEnd(';') + ';' + $env:WCB_BIN).TrimStart(';')
      [Environment]::SetEnvironmentVariable('Path', $path, 'User')
    }
    [Console]::Write([Environment]::ExpandEnvironmentVariables([string]$path))
  `;
  const child = Bun.spawn(
    [
      join(process.env.SystemRoot!, "System32/WindowsPowerShell/v1.0/powershell.exe"),
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      script,
    ],
    {
      env: { ...process.env, WCB_BIN: folder, WCB_ADD_BIN: add ? "1" : "0" },
      windowsHide: true,
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [status, output, error] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  if (status) throw Error(error || "Could not read the user PATH.");
  return output;
}

const defaults = () => ({
  home: homedir(),
  path: process.env.PATH ?? "",
  shell: process.env.SHELL ?? "",
  bun: process.execPath,
  windowsPath,
});

/** Only the built-in desktop host supplies the fixed CLI entry point. */
export function desktopCommand(entry: string, env = defaults()) {
  const folder = join(env.home, ".local", "bin");
  const file = join(folder, windows ? "w-code.cmd" : "w-code");
  const script = windows
    ? '@echo off\r\nsetlocal DisableDelayedExpansion\r\n"' +
      env.bun.replaceAll("%", "%%") +
      '" "' +
      entry.replaceAll("%", "%%") +
      '" %*\r\n'
    : "#!/bin/sh\nexec " + shellQuote(env.bun) + " " + shellQuote(entry) + ' "$@"\n';
  const shell = basename(env.shell);
  const profile = join(env.home, shell === "zsh" ? ".zshrc" : shell === "bash" ? ".bashrc" : ".profile");
  const line = 'export PATH="$PATH:$HOME/.local/bin" # W Code';
  const includes = (path: string) =>
    path.split(delimiter).some((part) => part && normalize(part) === normalize(folder));
  return async (action: Parameters<Methods["cliCommand"]>[0]): Promise<CliCommandState> => {
    const stat = lstatSync(file, { throwIfNoEntry: false });
    let installed =
      !!stat?.isFile() &&
      stat.size === Buffer.byteLength(script) &&
      readFileSync(file, "utf8") === script;
    const found = Bun.which("w-code", { PATH: env.path });
    const shadowedBy =
      found && normalize(found) !== normalize(file) ? found : stat && !installed ? file : undefined;
    if (action === "install" && !installed) {
      if (shadowedBy) throw Error("Another w-code command is already installed.");
      if (!existsSync(entry)) throw Error("This build is missing the W Code CLI.");
      mkdirSync(folder, { recursive: true });
      writeFileSync(file, script, { flag: "wx", mode: 0o755 });
      installed = true;
    }
    if (action === "remove") {
      if (!installed) throw Error("The command has changed. It was left untouched.");
      unlinkSync(file);
      installed = false;
    }
    const onPath = includes(env.path);
    const pathSetup =
      installed && !onPath && (windows || ["zsh", "bash", "sh"].includes(shell))
        ? windows
          ? "your user environment"
          : profile
        : undefined;
    let added = false;
    if (pathSetup) {
      if (windows) added = includes(await env.windowsPath(folder, action === "addToPath"));
      else {
        added = existsSync(profile) && readFileSync(profile, "utf8").split(/\r?\n/).includes(line);
        if (!added && action === "addToPath") {
          appendFileSync(profile, "\n" + line + "\n");
          added = true;
        }
      }
    }
    return { installedPath: installed ? file : undefined, shadowedBy, onPath, pathSetup, added };
  };
}
