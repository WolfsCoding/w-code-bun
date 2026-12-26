#!/usr/bin/env bun
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { renderANSI } from "uqr";
import { control, NoHost } from "@w-code/remote/control";
import { exec } from "@w-code/remote/network";
import { answerLine } from "@w-code/remote/reach";
import { backgroundService } from "@w-code/remote/service";
import type { AccessSnapshot, NetworkMode } from "@w-code/remote/types";
import { runRelay } from "./relay";
import { serve, stopWaiting } from "./serve";
import { usageCommand, usageHelp, usageOptions, usageOptionsHelp } from "./usage";
import { triageCommand, triageOptions } from "./triage";
import { threadCommand, threadHelp, threadOptions, threadOptionsHelp } from "./thread";

const help = `w-code: W Code without its window, and access from other devices

  w-code start                     Start W Code in the background
  w-code serve                     Run it in this terminal until Ctrl+C
  w-code status                    Show what runs and who may reach it
  w-code open [folder]             Open W Code, and add the folder to its projects
  w-code stop                      Stop a host this command started

  w-code network off|tailscale|lan [--port <number>]
                                   Choose who may reach this computer. Off at first
  w-code network relay <address>|off
                                   Let paired devices come in through a relay
  w-code network dev-servers on|off
                                   Let paired devices use the browser and local ports here. Off at first
  w-code pair                     Show a code that lets one device in
  w-code devices                   List paired devices
  w-code revoke <id>|--all         End a device's access

  w-code triage [--agent <name>]   Let an agent look into a problem with W Code, in this terminal

  w-code service install           Start W Code at sign-in and keep it running
  w-code service status|restart|uninstall

  w-code relay [--host <address>] [--port <number>]
                                   Run a relay in this terminal, on 127.0.0.1:4790 unless told
${threadHelp}
${usageHelp}

Options
  --profile <folder>               Use another profile than ~/.w-code-bun
  --json                           Print status, pair, devices, threads and usage as JSON
${threadOptionsHelp}
${usageOptionsHelp}
`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    profile: { type: "string" },
    port: { type: "string" },
    host: { type: "string" },
    log: { type: "string" },
    json: { type: "boolean" },
    all: { type: "boolean" },
    pair: { type: "boolean" },
    "dev-servers": { type: "boolean" },
    service: { type: "boolean" },
    help: { type: "boolean", short: "h" },
    ...threadOptions,
    ...usageOptions,
    ...triageOptions,
  },
});
const [command = "help", ...rest] = positionals;
const profile = resolve(values.profile || process.env.WCB_PROFILE || join(homedir(), ".w-code-bun"));
const log = join(profile, "host.log");
// Built, this file is dist/cli/main.js, next to the workbench it serves.
const bundled =
  basename(import.meta.dir) === "cli" && existsSync(join(import.meta.dir, "../index.html"));
const assets = bundled ? join(import.meta.dir, "..") : resolve(import.meta.dir, "../../../../dist");
const program = [process.execPath, import.meta.path];

const say = (text: string) => console.log(text);
const modes: Record<string, NetworkMode> = { off: "off", tailscale: "tailnet", lan: "lan" };
const modeNames: Record<NetworkMode, string> = {
  off: "Off. Only this computer can reach W Code.",
  tailnet: "Tailscale. Paired devices on your tailnet can reach W Code.",
  lan: "Local network and Tailscale. The local network connection is not encrypted.",
};
const running = () =>
  control(profile, "status").catch((error) => {
    if (error instanceof NoHost) return;
    throw error;
  });
const service = () =>
  backgroundService(
    {
      platform: process.platform,
      home: homedir(),
      env: process.env,
      uid: process.getuid?.() ?? 0,
      run: exec,
    },
    { program, profile, log },
  );

async function start() {
  if (await running()) return;
  if (!existsSync(join(assets, "index.html"))) throw Error("Build W Code first: bun run build:web");
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  const child = Bun.spawn([...program, "serve", "--profile", profile, "--log", log], {
    cwd: homedir(),
    stdio: ["ignore", "ignore", "ignore"],
    detached: true,
    windowsHide: true,
  });
  child.unref();
  for (const end = Date.now() + 20_000; Date.now() < end && child.exitCode === null;) {
    if (await running()) return;
    await Bun.sleep(100);
  }
  if (!(await running())) throw Error("W Code did not start. See " + log);
}
/** Ends the host and waits until its process is gone, which is when another one can take the profile. */
async function stop({ pid }: { pid: number }) {
  await control(profile, "stop");
  for (const end = Date.now() + 10_000; Date.now() < end; await Bun.sleep(100))
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
  throw Error("W Code did not stop. Its process is " + pid + ".");
}
function showAccess(state: AccessSnapshot) {
  say("Network   " + modeNames[state.network]);
  for (const { url } of state.endpoints) say("          " + url);
  if (state.problem) say("          " + state.problem);
  if (state.devServers) say("Servers   Paired devices can use the browser and local ports here.");
  if (state.relay) say(`Relay     ${state.relay.url} ${state.relay.error ?? state.relay.state}`);
}
function showDevices(devices: AccessSnapshot["devices"]) {
  if (!devices.length) return say("No device is paired.");
  for (const device of devices)
    say(
      [
        device.id.slice(0, 8),
        device.name.padEnd(28),
        device.online ? "connected" : "last used " + new Date(device.seen).toLocaleString(),
      ].join("  "),
    );
}
function browse(url: string) {
  const opener =
    process.platform === "win32"
      ? ["rundll32", "url.dll,FileProtocolHandler"]
      : [process.platform === "darwin" ? "open" : "xdg-open"];
  Bun.spawn([...opener, url], { stdio: ["ignore", "ignore", "ignore"], windowsHide: true }).unref();
}

const commands: Record<string, () => Promise<unknown>> = {
  help: async () => say(help),
  serve: () => serve({ profile, assets, kind: values.service ? "service" : "serve", log: values.log }),
  async start() {
    await start();
    say("W Code runs in the background. Stop it with: w-code stop");
  },
  async status() {
    const state = await running();
    if (values.json) return say(JSON.stringify(state ?? null));
    if (!state) {
      say("W Code is not running. Start it with: w-code start");
      process.exitCode = 3;
      return;
    }
    const by = { app: "in its window", serve: "without a window", service: "as a background service" };
    say(`W Code    Runs ${by[state.kind]} on ${state.label}, process ${state.pid}`);
    say("Agents    " + (state.running ? state.running + " working" : "None working"));
    showAccess(state);
    say("Devices   " + state.devices.length + " paired. List them with: w-code devices");
  },
  async open() {
    await start();
    const [folder] = rest;
    if (folder) {
      const { name, root } = await control(profile, "project", resolve(folder));
      say(`Added ${name} (${root}).`);
    }
    const { url, kind } = await control(profile, "window");
    if (kind === "app") {
      await control(profile, "show");
      say("W Code is open in its own window.");
    } else browse(url);
  },
  async stop() {
    const state = await running();
    if (!state) return say("W Code is not running.");
    if (state.kind === "app")
      throw Error(
        "W Code runs in its window. Close that window instead, or choose Quit in its File menu if closing only hides it.",
      );
    if (state.kind === "service")
      throw Error("The background service would start it again. Use: w-code service uninstall");
    await stop(state);
    say("W Code stopped.");
  },
  async network() {
    const [name = "", url] = rest;
    if (name === "relay" && url) {
      if (url === "off") return showAccess(await control(profile, "access", { type: "relayOff" }));
      // An argument would stay in the shell's history.
      const key = process.env.WCB_RELAY_KEY || prompt("Access key:") || "";
      return showAccess(await control(profile, "access", { type: "relay", url, key }));
    }
    if (name === "dev-servers" && (url === "on" || url === "off"))
      return showAccess(await control(profile, "access", { type: "devServers", on: url === "on" }));
    if (!Object.hasOwn(modes, name))
      throw Error(
        "Use: w-code network off|tailscale|lan, w-code network relay <address>|off, or w-code network dev-servers on|off",
      );
    const port = values.port === undefined ? undefined : Number(values.port);
    showAccess(await control(profile, "access", { type: "network", mode: modes[name], port }));
  },
  async pair() {
    const { endpoints, relay, label } = await control(profile, "access", { type: "snapshot" });
    // Over SSH or WSL the other side reaches the gateway by itself and only needs the code.
    if (!values.json && !endpoints.length && !relay)
      throw Error("Nothing can reach this computer yet. Choose who may: w-code network tailscale");
    const { code } = await control(profile, "access", { type: "code" });
    if (!code) throw Error("W Code gave no code.");
    if (values.json) return say(JSON.stringify(code));
    const [link] = code.links;
    say(renderANSI(link.url, { border: 2 }));
    say("Open this on the other device:");
    for (const { url } of code.links) say("  " + url);
    say("\nCode  " + code.code);
    say("It works once, for five minutes. Whoever uses it can run commands as you on " + label + ".");
  },
  /** What W Code on another machine runs here over SSH or WSL. Not in the help. */
  async connect() {
    await start();
    const host = await control(
      profile,
      "gateway",
      values.port === undefined ? undefined : Number(values.port),
    );
    if (values["dev-servers"]) await control(profile, "access", { type: "devServers", on: true });
    const code = values.pair
      ? (await control(profile, "access", { type: "code" })).code?.code
      : undefined;
    say(answerLine({ ...host, code }));
  },
  async devices() {
    const { devices } = await control(profile, "access", { type: "snapshot" });
    if (values.json) say(JSON.stringify(devices));
    else showDevices(devices);
  },
  async revoke() {
    if (values.all) {
      await control(profile, "access", { type: "revokeAll" });
      return say("Every device is out.");
    }
    const [id = ""] = rest;
    const { devices } = await control(profile, "access", { type: "snapshot" });
    const found = devices.filter((device) => id.length >= 4 && device.id.startsWith(id));
    if (found.length !== 1) throw Error("Name one device by its id. List them with: w-code devices");
    await control(profile, "access", { type: "revoke", id: found[0].id });
    say(found[0].name + " is out.");
  },
  async triage() {
    const state = await running().catch(() => undefined);
    const host = state ? `runs as process ${state.pid}, started as ${state.kind}` : "does not answer";
    await triageCommand(profile, host, values);
  },
  thread: () => threadCommand(profile, rest, values),
  usage: () => usageCommand(profile, rest, values),
  relay: () =>
    runRelay({
      profile,
      assets,
      hostname: values.host,
      port: values.port === undefined ? undefined : Number(values.port),
    }),
  async service() {
    const manager = service();
    const state = await running();
    const own = state?.kind === "service";
    switch (rest[0]) {
      case "install":
        if (!existsSync(join(assets, "index.html")))
          throw Error("Build W Code first: bun run build:web");
        if (state && state.kind !== "app") await stop(state);
        stopWaiting(profile);
        await manager.install();
        say("W Code starts at sign-in and keeps running. Log: " + log);
        if (state?.kind === "app") say("It takes over once the open window closes.");
        if ("hint" in manager && manager.hint) say(manager.hint);
        return say("Remove it with: w-code service uninstall");
      case "uninstall":
        await manager.uninstall();
        stopWaiting(profile);
        // systemd and launchd have ended it by now. Windows only removes the task.
        if (own && (await running())) await stop(state);
        return say("The background service is gone. Your projects and threads stay.");
      case "restart":
        if (!(await manager.installed())) throw Error("The background service is not installed.");
        if (own) await stop(state);
        stopWaiting(profile);
        await manager.start();
        return say("Restarted.");
      case "status":
      case undefined:
        say((await manager.installed()) ? "Installed" : "Not installed");
        say(own ? "Running" : state ? "W Code runs without it" : "Not running");
        return say("Log: " + log);
      default:
        throw Error("Use: w-code service install|status|restart|uninstall");
    }
  },
};

try {
  const name = values.help ? "help" : command;
  if (!Object.hasOwn(commands, name)) throw Error(`Unknown command: ${name}\n\n${help}`);
  await commands[name]();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
if (command === "serve") process.exit();
