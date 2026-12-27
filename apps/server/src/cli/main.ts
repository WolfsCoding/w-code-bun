#!/usr/bin/env bun
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { renderANSI } from "uqr";
import { Effect } from "effect";
import { HostControl } from "@w-code/remote/control";
import { attempt, CliError, Shutdown } from "./lifecycle";
import { exec } from "@w-code/remote/network";
import { answerLine } from "@w-code/remote/reach";
import { BackgroundService } from "@w-code/remote/service";
import type { AccessSnapshot, NetworkMode } from "@w-code/remote/types";
import { relayEffect } from "./relay";
import { HostLifecycle, serveEffect, stopWaiting } from "./serve";
import { usageEffect, usageHelp, usageOptions, usageOptionsHelp } from "./usage";
import { triageEffect, triageOptions } from "./triage";
import { threadEffect, threadHelp, threadOptions, threadOptionsHelp } from "./thread";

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
const main = Effect.gen(function* () {
  const control = yield* HostControl;
  const running = control("status").pipe(Effect.catchTag("NoHost", () => Effect.succeed(undefined)));
  const service = () =>
    BackgroundService.layer(
      {
        platform: process.platform,
        home: homedir(),
        env: process.env,
        uid: process.getuid?.() ?? 0,
        run: exec,
      },
      { program, profile, log },
    );

  const start = Effect.gen(function* () {
    if (yield* running) return;
    if (!existsSync(join(assets, "index.html")))
      return yield* Effect.fail(new CliError({ message: "Build W Code first: bun run build:web" }));
    const child = yield* attempt(() => {
      mkdirSync(profile, { recursive: true, mode: 0o700 });
      const child = Bun.spawn([...program, "serve", "--profile", profile, "--log", log], {
        cwd: homedir(),
        stdio: ["ignore", "ignore", "ignore"],
        detached: true,
        windowsHide: true,
      });
      child.unref();
      return child;
    });
    for (const end = Date.now() + 20_000; Date.now() < end && child.exitCode === null;) {
      if (yield* running) return;
      yield* Effect.sleep(100);
    }
    if (!(yield* running))
      return yield* Effect.fail(new CliError({ message: "W Code did not start. See " + log }));
  });
  /** Ends the host and waits until its process is gone, which is when another one can take the profile. */
  const stop = Effect.fn("Cli.stop")(function* ({ pid }: { pid: number }) {
    yield* control("stop");
    for (const end = Date.now() + 10_000; Date.now() < end; yield* Effect.sleep(100))
      try {
        process.kill(pid, 0);
      } catch {
        return;
      }
    return yield* Effect.fail(
      new CliError({ message: "W Code did not stop. Its process is " + pid + "." }),
    );
  });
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
          device.online ? "connected" : "last used " + new Date(device.seen).toLocaleString("en-US"),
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

  const commands = {
    help: () => Effect.sync(() => say(help)),
    serve: () =>
      serveEffect({ profile, assets, kind: values.service ? "service" : "serve", log: values.log }).pipe(
        Effect.scoped,
        Effect.provide(HostLifecycle.live),
        Effect.provide(Shutdown.layer()),
      ),
    start: () =>
      Effect.gen(function* () {
        yield* start;
        say("W Code runs in the background. Stop it with: w-code stop");
      }),
    status: () =>
      Effect.gen(function* () {
        const state = yield* running;
        if (values.json) return say(JSON.stringify(state ?? null));
        if (!state) {
          say("W Code is not running. Start it with: w-code start");
          process.exitCode = 3;
          return;
        }
        const by = {
          app: "in its window",
          serve: "without a window",
          service: "as a background service",
        };
        say(`W Code    Runs ${by[state.kind]} on ${state.label}, process ${state.pid}`);
        say("Agents    " + (state.running ? state.running + " working" : "None working"));
        showAccess(state);
        say("Devices   " + state.devices.length + " paired. List them with: w-code devices");
      }),
    open: () =>
      Effect.gen(function* () {
        yield* start;
        const [folder] = rest;
        if (folder) {
          const { name, root } = yield* control("project", resolve(folder));
          say(`Added ${name} (${root}).`);
        }
        const { url, kind } = yield* control("window");
        if (kind === "app") {
          yield* control("show");
          say("W Code is open in its own window.");
        } else browse(url);
      }),
    stop: () =>
      Effect.gen(function* () {
        const state = yield* running;
        if (!state) return say("W Code is not running.");
        if (state.kind === "app")
          return yield* Effect.fail(
            new CliError({
              message:
                "W Code runs in its window. Close that window instead, or choose Quit in its File menu if closing only hides it.",
            }),
          );
        if (state.kind === "service")
          return yield* Effect.fail(
            new CliError({
              message: "The background service would start it again. Use: w-code service uninstall",
            }),
          );
        yield* stop(state);
        say("W Code stopped.");
      }),
    network: () =>
      Effect.gen(function* () {
        const [name = "", url] = rest;
        if (name === "relay" && url) {
          if (url === "off") return showAccess(yield* control("access", { type: "relayOff" }));
          // An argument would stay in the shell's history.
          const key = process.env.WCB_RELAY_KEY || prompt("Access key:") || "";
          return showAccess(yield* control("access", { type: "relay", url, key }));
        }
        if (name === "dev-servers" && (url === "on" || url === "off"))
          return showAccess(yield* control("access", { type: "devServers", on: url === "on" }));
        if (!Object.hasOwn(modes, name))
          return yield* Effect.fail(
            new CliError({
              message:
                "Use: w-code network off|tailscale|lan, w-code network relay <address>|off, or w-code network dev-servers on|off",
            }),
          );
        const port = values.port === undefined ? undefined : Number(values.port);
        showAccess(yield* control("access", { type: "network", mode: modes[name], port }));
      }),
    pair: () =>
      Effect.gen(function* () {
        const { endpoints, relay, label } = yield* control("access", { type: "snapshot" });
        // Over SSH or WSL the other side reaches the gateway by itself and only needs the code.
        if (!values.json && !endpoints.length && !relay)
          return yield* Effect.fail(
            new CliError({
              message: "Nothing can reach this computer yet. Choose who may: w-code network tailscale",
            }),
          );
        const { code } = yield* control("access", { type: "code" });
        if (!code) return yield* Effect.fail(new CliError({ message: "W Code gave no code." }));
        if (values.json) return say(JSON.stringify(code));
        const [link] = code.links;
        say(renderANSI(link.url, { border: 2 }));
        say("Open this on the other device:");
        for (const { url } of code.links) say("  " + url);
        say("\nCode  " + code.code);
        say(
          "It works once, for five minutes. Whoever uses it can run commands as you on " + label + ".",
        );
      }),
    /** What W Code on another machine runs here over SSH or WSL. Not in the help. */
    connect: () =>
      Effect.gen(function* () {
        yield* start;
        const host = yield* control(
          "gateway",
          values.port === undefined ? undefined : Number(values.port),
        );
        if (values["dev-servers"]) yield* control("access", { type: "devServers", on: true });
        const code = values.pair ? (yield* control("access", { type: "code" })).code?.code : undefined;
        say(answerLine({ ...host, code }));
      }),
    devices: () =>
      Effect.gen(function* () {
        const { devices } = yield* control("access", { type: "snapshot" });
        if (values.json) say(JSON.stringify(devices));
        else showDevices(devices);
      }),
    revoke: () =>
      Effect.gen(function* () {
        if (values.all) {
          yield* control("access", { type: "revokeAll" });
          return say("Every device is out.");
        }
        const [id = ""] = rest;
        const { devices } = yield* control("access", { type: "snapshot" });
        const found = devices.filter((device) => id.length >= 4 && device.id.startsWith(id));
        if (found.length !== 1)
          return yield* Effect.fail(
            new CliError({ message: "Name one device by its id. List them with: w-code devices" }),
          );
        yield* control("access", { type: "revoke", id: found[0].id });
        say(found[0].name + " is out.");
      }),
    triage: () =>
      Effect.gen(function* () {
        const state = yield* running.pipe(Effect.catch(() => Effect.succeed(undefined)));
        const host = state
          ? `runs as process ${state.pid}, started as ${state.kind}`
          : "does not answer";
        yield* triageEffect(profile, host, values);
      }),
    thread: () => threadEffect(rest, values),
    usage: () => usageEffect(rest, values),
    relay: () =>
      relayEffect({
        profile,
        assets,
        hostname: values.host,
        port: values.port === undefined ? undefined : Number(values.port),
      }).pipe(Effect.provide(Shutdown.layer())),
    service: () =>
      Effect.gen(function* () {
        const manager = yield* BackgroundService;
        const state = yield* running;
        const own = state?.kind === "service";
        switch (rest[0]) {
          case "install":
            if (!existsSync(join(assets, "index.html")))
              return yield* Effect.fail(
                new CliError({ message: "Build W Code first: bun run build:web" }),
              );
            if (state && state.kind !== "app") yield* stop(state);
            yield* attempt(() => stopWaiting(profile));
            yield* manager.install;
            say("W Code starts at sign-in and keeps running. Log: " + log);
            if (state?.kind === "app") say("It takes over once the open window closes.");
            if ("hint" in manager && manager.hint) say(manager.hint);
            return say("Remove it with: w-code service uninstall");
          case "uninstall":
            yield* manager.uninstall;
            yield* attempt(() => stopWaiting(profile));
            // systemd and launchd have ended it by now. Windows only removes the task.
            if (own && (yield* running)) yield* stop(state);
            return say("The background service is gone. Your projects and threads stay.");
          case "restart":
            if (!(yield* manager.installed))
              return yield* Effect.fail(
                new CliError({ message: "The background service is not installed." }),
              );
            if (own) yield* stop(state);
            yield* attempt(() => stopWaiting(profile));
            yield* manager.start;
            return say("Restarted.");
          case "status":
          case undefined:
            say((yield* manager.installed) ? "Installed" : "Not installed");
            say(own ? "Running" : state ? "W Code runs without it" : "Not running");
            return say("Log: " + log);
          default:
            return yield* Effect.fail(
              new CliError({ message: "Use: w-code service install|status|restart|uninstall" }),
            );
        }
      }).pipe(Effect.provide(service())),
  };

  const name = values.help ? "help" : command;
  if (!Object.hasOwn(commands, name))
    return yield* Effect.fail(new CliError({ message: `Unknown command: ${name}\n\n${help}` }));
  yield* commands[name as keyof typeof commands]();
});

try {
  await Effect.runPromise(main.pipe(Effect.provide(HostControl.layer(profile))));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
if (command === "serve") process.exit();
