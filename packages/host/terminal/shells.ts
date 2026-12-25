import { lstatSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { pathPrompt } from "./pathPrompt";

/** `interactive` holds the arguments that only a shell without a command to run takes. */
export type Shell = { name: string; argv: string[]; interactive?: string[] };
type Environment = Record<string, string | undefined>;

// `existsSync` misses the links that apps from the Microsoft Store put in WindowsApps.
function exists(path: string) {
  try {
    return !lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}
/** Windows ships `wsl.exe` without a distribution, and then it only prints how to get one. */
function hasDistribution(system: string) {
  const key = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss";
  const query = [join(system, "reg.exe"), "query", key, "/v", "DefaultDistribution"];
  try {
    return Bun.spawnSync(query, { stdout: "ignore", stderr: "ignore", timeout: 2000 }).success;
  } catch {
    return false;
  }
}

/** The shells of this computer, the default first. They run without a PowerShell profile. */
export function foundShells(
  env: Environment = process.env,
  windows = process.platform === "win32",
  has = exists,
  distribution = hasDistribution,
): Shell[] {
  const shell = env.SHELL;
  if (!windows) return [{ name: "Shell", argv: [shell && isAbsolute(shell) ? shell : "/bin/sh", "-i"] }];
  // Never search the project directory for a shell or load a project-supplied profile.
  const system = join(env.SystemRoot || "C:\\Windows", "System32");
  const powershell = ["-NoLogo", "-NoProfile"];
  const interactive = ["-NoExit", "-Command", pathPrompt];
  const shells: Shell[] = [
    {
      name: "PowerShell",
      argv: [join(system, "WindowsPowerShell", "v1.0", "powershell.exe"), ...powershell],
      interactive,
    },
    { name: "Command Prompt", argv: [join(system, "cmd.exe"), "/d"] },
  ];
  const programs = [env.ProgramW6432, env.ProgramFiles].filter((folder) => !!folder) as string[];
  const local = env.LOCALAPPDATA ? [env.LOCALAPPDATA] : [];
  const pwsh = [
    ...programs.map((folder) => join(folder, "PowerShell", "7", "pwsh.exe")),
    ...local.map((folder) => join(folder, "Microsoft", "WindowsApps", "pwsh.exe")),
  ].find(has);
  if (pwsh) shells.push({ name: "PowerShell 7", argv: [pwsh, ...powershell], interactive });
  const bash = [...programs, ...local.map((folder) => join(folder, "Programs"))]
    .map((folder) => join(folder, "Git", "bin", "bash.exe"))
    .find(has);
  if (bash) shells.push({ name: "Git Bash", argv: [bash, "--login", "-i"] });
  const wsl = join(system, "wsl.exe");
  if (has(wsl) && distribution(system)) shells.push({ name: "WSL", argv: [wsl] });
  return shells;
}
