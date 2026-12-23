import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Exec } from "./network";

// Adapted from T3 Code's apps/server/src/cloud/bootService.ts.
export type Machine = {
  platform: NodeJS.Platform;
  home: string;
  env: Record<string, string | undefined>;
  uid: number;
  run: Exec;
};
/** What the service starts: this program with `serve`, on this profile. */
export type ServicePlan = { program: string[]; profile: string; log: string };

const unit = "w-code.service";
const label = "dev.wcode.bun.service";

const xml = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
/** Windows paths hold no quotes, so only the backslashes before the closing one double. */
const windowsArgument = (text: string) => `"${text.replace(/(\\+)$/, "$1$1")}"`;
function systemdValue(text: string) {
  return `"${text.replaceAll("%", "%%").replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}
const command = ({ program, profile, log }: ServicePlan) => [
  ...program,
  "serve",
  "--service",
  "--profile",
  profile,
  "--log",
  log,
];

export function systemdUnit(plan: ServicePlan, path: string) {
  // systemd expands variables in ExecStart only.
  const start = command(plan).map((item) => systemdValue(item).replaceAll("$", () => "$$"));
  return `[Unit]
Description=W Code
StartLimitIntervalSec=300
StartLimitBurst=5

[Service]
WorkingDirectory=%h
Environment=${systemdValue("PATH=" + path)}
ExecStart=${start.join(" ")}
KillMode=mixed
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
`;
}
export function launchAgent(plan: ServicePlan, path: string, home: string) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${label}</string>
  <key>ProgramArguments</key>
  <array>
${command(plan)
  .map((argument) => `    <string>${xml(argument)}</string>`)
  .join("\n")}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${xml(path)}</string>
  </dict>
  <key>WorkingDirectory</key>
  <string>${xml(home)}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>5</integer>
  <key>ProcessType</key>
  <string>Interactive</string>
</dict>
</plist>
`;
}
/**
 * A console program a task starts opens a window unless a headless console hosts it. That
 * console reports success whatever happens, so restart-on-failure never fires. The trigger that
 * repeats every minute starts the host again instead, and is ignored while it runs.
 */
export function scheduledTask(plan: ServicePlan, user: string, home: string, conhost: string) {
  const args = ["--headless", ...command(plan).map(windowsArgument)].join(" ");
  return `<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>W Code, reachable without its window</Description>
  </RegistrationInfo>
  <Triggers>
    <LogonTrigger>
      <UserId>${xml(user)}</UserId>
    </LogonTrigger>
    <TimeTrigger>
      <StartBoundary>2000-01-01T00:00:00</StartBoundary>
      <Repetition>
        <Interval>PT1M</Interval>
      </Repetition>
    </TimeTrigger>
  </Triggers>
  <Principals>
    <Principal id="Author">
      <UserId>${xml(user)}</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>LeastPrivilege</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>5</Priority>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${xml(conhost)}</Command>
      <Arguments>${xml(args)}</Arguments>
      <WorkingDirectory>${xml(home)}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
`;
}

/** Starts W Code at sign-in and again when it ends. Only the `w-code service` command uses this. */
export function backgroundService(machine: Machine, plan: ServicePlan) {
  const { platform, home, env, uid, run } = machine;
  const path = env.PATH ?? "/usr/local/bin:/usr/bin:/bin";
  async function must(name: string, ...args: string[]) {
    const { code, stdout, stderr } = await run(name, args, { timeout: 120_000 });
    if (code) throw Error(`${name} ${args[0]} failed.\n${(stderr || stdout).trim()}`);
  }
  function write(file: string, content: string | Buffer) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content, { mode: 0o600 });
  }

  if (platform === "win32") {
    const user = [env.USERDOMAIN, env.USERNAME].filter(Boolean).join("\\");
    const system = (env.SystemRoot ?? "C:\\Windows") + "\\System32\\";
    const schtasks = system + "schtasks.exe";
    // Every user of the computer shares one list of tasks.
    const task = ["/TN", "w-code-" + user.replace(/[\\/:*?"<>|]/g, "-")];
    const installed = async () => !(await run(schtasks, ["/Query", ...task])).code;
    return {
      installed,
      async install() {
        const file = join(plan.profile, "service-task.xml");
        const text = scheduledTask(plan, user, home, system + "conhost.exe");
        // Task Scheduler reads UTF-16 with a byte order mark.
        write(file, Buffer.from("\ufeff" + text, "utf16le"));
        try {
          await must(schtasks, "/Create", "/XML", file, ...task, "/F");
        } finally {
          rmSync(file, { force: true });
        }
        await must(schtasks, "/Run", ...task);
      },
      /** The host keeps running, so the caller stops it. */
      async uninstall() {
        if (await installed()) await must(schtasks, "/Delete", ...task, "/F");
      },
      start: () => must(schtasks, "/Run", ...task),
    };
  }
  if (platform === "linux") {
    const config = env.XDG_CONFIG_HOME?.startsWith("/") ? env.XDG_CONFIG_HOME : join(home, ".config");
    const file = join(config, "systemd", "user", unit);
    const systemctl = (...args: string[]) => must("systemctl", "--user", ...args);
    return {
      installed: async () => existsSync(file),
      async install() {
        write(file, systemdUnit(plan, path));
        await systemctl("daemon-reload");
        await systemctl("enable", unit);
        await systemctl("restart", unit);
      },
      async uninstall() {
        if (!existsSync(file)) return;
        await systemctl("disable", "--now", unit);
        rmSync(file);
        await systemctl("daemon-reload");
      },
      start: () => systemctl("restart", unit),
      hint: "It stops when you sign out. To keep it running, use: loginctl enable-linger",
    };
  }
  if (platform === "darwin") {
    const file = join(home, "Library", "LaunchAgents", label + ".plist");
    const domain = "gui/" + uid;
    const bootout = () => run("launchctl", ["bootout", "--wait", domain + "/" + label]);
    return {
      installed: async () => existsSync(file),
      async install() {
        await bootout();
        write(file, launchAgent(plan, path, home));
        await must("launchctl", "enable", domain + "/" + label);
        await must("launchctl", "bootstrap", domain, file);
      },
      async uninstall() {
        if (!existsSync(file)) return;
        await bootout();
        rmSync(file);
      },
      start: () => must("launchctl", "kickstart", "-k", domain + "/" + label),
    };
  }
  throw Error("The background service works on Windows, macOS and Linux.");
}
