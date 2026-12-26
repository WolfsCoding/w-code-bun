import { Effect } from "effect";
import { attempt, RemoteError, waitFor } from "./store";
import { Glob } from "bun";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Exec } from "./network";

/** A process that keeps a way to another machine open. */
export type Held = { exited: Promise<string>; stop: () => void };
export type Hold = (command: string, args: string[]) => Held;

export const hold: Hold = (command, args) => {
  const child = Bun.spawn([command, ...args], {
    stdin: "pipe",
    stdout: "ignore",
    stderr: "pipe",
    windowsHide: true,
  });
  const errors = new Response(child.stderr).text();
  return {
    exited: child.exited.then(() => errors),
    stop: () => child.kill(),
  };
};

/** What the other side prints for this one, after whatever its login shell says. */
const mark = "w-code:";
export type RemoteHost = { port: number; id: string; label: string; code?: string };
/** Runs a script in the other machine's `sh`. It holds no single quotes, so any login shell passes it on. */
export type Shell = (
  script: string,
  options?: { stdin?: Uint8Array<ArrayBuffer>; timeout?: number; signal?: AbortSignal },
) => ReturnType<Exec>;

// -- SSH. The user's own ssh signs in, with the user's config and agent.

/** `user@host`, `host:port` or a name from the SSH config. It must never read as an option. */
export function sshTarget(text: string) {
  const match = /^((?:[\w.-]+@)?\w[\w.-]*)(?::(\d{1,5}))?$/.exec(text.trim());
  if (!match || match[1].startsWith("-") || Number(match[2] ?? 22) > 65535)
    throw Error("Type an SSH address, such as ada@studio or ada@studio:2222.");
  return { host: match[1], port: match[2] };
}
export function sshArgs(target: string, options: string[], command?: string) {
  const { host, port } = sshTarget(target);
  const fixed = {
    // Never asks: an unknown host key or a missing login fails.
    BatchMode: "yes",
    ConnectTimeout: "10",
    ServerAliveInterval: "15",
    // The host's entry in the config may set these for the user's own logins.
    RemoteCommand: "none",
    RequestTTY: "no",
    ControlMaster: "no",
    ControlPath: "none",
    PermitLocalCommand: "no",
    ForwardAgent: "no",
    ForwardX11: "no",
  };
  return [
    ...Object.entries(fixed).flatMap(([key, value]) => ["-o", `${key}=${value}`]),
    ...options,
    ...(port ? ["-p", port] : []),
    "--",
    host,
    ...(command ? [command] : []),
  ];
}
export const sshShell =
  (run: Exec, target: string): Shell =>
  (script, options) =>
    run("ssh", sshArgs(target, [], `sh -c '${script}'`), options);
export const sshForward = (start: Hold, target: string, local: number, remote: number) =>
  start(
    "ssh",
    sshArgs(target, [
      "-N",
      "-o",
      "ExitOnForwardFailure=yes",
      "-L",
      `127.0.0.1:${local}:127.0.0.1:${remote}`,
    ]),
  );
export function sshProblem(target: string, stderr: string) {
  if (/host key verification failed|no matching host key/i.test(stderr))
    return `This computer does not know the key of ${target}, or the key changed. Run "ssh ${target}" in a terminal once and check it.`;
  if (/permission denied|too many authentication/i.test(stderr))
    return `${target} did not accept your SSH login. It has to work without a password prompt, so add a key to your SSH agent first.`;
  if (/could not resolve|timed out|refused|unreachable|no route/i.test(stderr))
    return `Could not reach ${target} over SSH.`;
  return `SSH to ${target} failed. ${stderr.trim().split("\n").at(-1) ?? ""}`.trim();
}

// -- WSL

const distroName = /^(?!\.{1,2}$)[\w.-](?:[\w .-]*[\w.-])?$/;
/** Reads the registry, because `wsl.exe` offers to install WSL where there is none. */
export async function wslDistros(run: Exec, platform = process.platform) {
  if (platform !== "win32") return [];
  const key = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss";
  const { code, stdout } = await run("reg", ["query", key, "/s", "/v", "DistributionName"], {
    timeout: 5000,
  }).catch(() => ({ code: 1, stdout: "" }));
  if (code) return [];
  return [...stdout.matchAll(/DistributionName\s+REG_SZ\s+(.+?)\r?$/gm)]
    .map(([, name]) => name.trim())
    .filter(
      (name) => distroName.test(name) && !name.startsWith("-") && !name.startsWith("docker-desktop"),
    );
}
export const wslShell =
  (run: Exec, distro: string): Shell =>
  async (script, { stdin, timeout, signal } = {}) => {
    const wsl = (args: string[], stdin: Uint8Array<ArrayBuffer>) =>
      run("wsl.exe", ["-d", distro, "--exec", ...args], { stdin, timeout, signal });
    // Scripts go in on stdin, because wsl.exe rewrites quotes in arguments.
    const sh = (text: string) => wsl(["sh", "-s"], new TextEncoder().encode(text + "\n"));
    if (!stdin) return sh(script);
    const file = "/tmp/w-code-" + crypto.randomUUID();
    const sent = await wsl(["dd", "of=" + file, "bs=65536"], stdin);
    return sent.code ? sent : sh(`(${script}) < ${file}; c=$?; rm -f ${file}; exit $c`);
  };
/** WSL shuts a distribution down once nothing from Windows uses it. This waits on an open pipe. */
export const wslAwake = (start: Hold, distro: string) =>
  start("wsl.exe", ["-d", distro, "--exec", "cat"]);

// -- The host over there. W Code brings its own, and only Bun has to be there already.

const launcher = `#!/bin/sh
if command -v bun >/dev/null 2>&1; then bun=bun; else bun="$HOME/.bun/bin/bun"; fi
exec "$bun" "$(dirname "$0")/cli/main.js" "$@"
`;
export type Runtime = { version: string; archive: () => Promise<Uint8Array<ArrayBuffer>> };
/** This build of W Code, to run on another machine. `folder` is the built \`dist\`. */
export async function runtimeOf(folder: string): Promise<Runtime> {
  if (!existsSync(join(folder, "cli/main.js"))) throw Error("Build W Code first: bun run build:web");
  const hash = createHash("sha256").update(launcher);
  // Bytes, because Bun.Archive in 1.4.3 packs a Bun.file as an empty one.
  const files: Record<string, Uint8Array<ArrayBuffer> | string> = { run: launcher };
  const names = await Array.fromAsync(new Glob("**/*").scan({ cwd: folder }));
  for (const name of names.map((name) => name.replaceAll("\\", "/")).sort()) {
    files[name] = await Bun.file(join(folder, name)).bytes();
    hash.update(name + "\0").update(files[name]);
  }
  return {
    version: hash.digest("hex").slice(0, 16),
    archive: () => new Bun.Archive(files, { compress: "gzip" }).bytes(),
  };
}

const probe = (version: string) =>
  `b=$(command -v bun || echo "$HOME/.bun/bin/bun"); ` +
  `echo "${mark}bun $("$b" --version 2>/dev/null)"; ` +
  `[ -f "$HOME/.w-code-bun/runtime/${version}/run" ] && echo "${mark}ready"; exit 0`;
const install = (version: string) =>
  `set -e; umask 077; d="$HOME/.w-code-bun/runtime"; t="$d/.new-$$"; mkdir -p "$t"; ` +
  `tar -xzf - -C "$t"; if [ -e "$d/${version}" ]; then rm -rf "$t"; else mv "$t" "$d/${version}"; fi; ` +
  `echo "${mark}ready"`;
// The login shell knows where the user's agents are. "$HOME" and exec read alike in bash, zsh and fish.
const launch = (version: string, args: string) =>
  `exec "\${SHELL:-/bin/sh}" -lc "exec sh \\"\\$HOME/.w-code-bun/runtime/${version}/run\\" ${args}"`;

const lines = (stdout: string) =>
  stdout
    .split(/\r?\n/)
    .filter((line) => line.startsWith(mark))
    .map((line) => line.slice(mark.length));

/** Has a host run on the other machine, brings this build there first if needed, and asks for its gateway. */
export const startThereEffect = Effect.fn("MachineDirectory.startThere")(function* (
  shell: Shell,
  runtime: Runtime,
  options: { pair: boolean; port?: number; devServers?: boolean; problem: (stderr: string) => string },
) {
  const fail = (message: string) => Effect.fail(new RemoteError({ message }));
  const call = (script: string, timeout: number, stdin?: Uint8Array<ArrayBuffer>) =>
    waitFor((signal) => shell(script, { timeout, signal, stdin }));
  const { version, archive } = runtime;
  const found = yield* call(probe(version), 60_000);
  const said = lines(found.stdout);
  const bun = said.find((line) => line.startsWith("bun"))?.slice(4);
  if (bun === undefined)
    return yield* fail(
      found.code === 255 || !found.stderr
        ? options.problem(found.stderr)
        : "The other machine has no POSIX shell. W Code runs on Linux, macOS and WSL there.",
    );
  const [major = 0, minor = 0] = bun.split(".").map(Number);
  if (!(major > 1 || (major === 1 && minor >= 4)))
    return yield* fail(
      bun
        ? `The other machine has Bun ${bun}. W Code needs 1.4 or newer: bun upgrade`
        : "Install Bun on the other machine first: https://bun.sh",
    );
  if (!said.includes("ready")) {
    const sent = yield* call(install(version), 300_000, yield* waitFor(archive));
    if (!lines(sent.stdout).includes("ready"))
      return yield* fail(
        "Could not copy W Code to the other machine. " + sent.stderr.trim().slice(-300),
      );
  }
  const args = ["connect", ...(options.pair ? ["--pair"] : [])];
  if (options.devServers) args.push("--dev-servers");
  if (options.port) args.push("--port", String(options.port));
  const started = yield* call(launch(version, args.join(" ")), 60_000);
  const reply = lines(started.stdout)[0];
  if (!reply) return yield* fail("W Code did not start there. " + started.stderr.trim().slice(-300));
  const { port, id, label, code } = yield* attempt(() => JSON.parse(reply) as Partial<RemoteHost>);
  if (!Number.isInteger(port) || typeof id !== "string" || typeof label !== "string")
    return yield* fail("The other machine gave an answer W Code does not know.");
  return { port: port!, id, label, code: typeof code === "string" ? code : undefined };
});

export function startThere(...args: Parameters<typeof startThereEffect>): Promise<RemoteHost> {
  return Effect.runPromise(startThereEffect(...args));
}
/** The line `w-code connect` prints for the machine that asked. */
export const answerLine = (host: RemoteHost) => mark + JSON.stringify(host);
