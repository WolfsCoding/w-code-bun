// Runs the tools for devices on another machine through the user's own ssh. Where it looks for them
// is adapted from T3 Code's sshDeviceScript.ts. See NOTICE.md.
import { readFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { lookup } from "node:dns/promises";
import { basename } from "node:path";
import { sshArgs, sshProblem } from "@w-code/remote/reach";
import { shellLine } from "./android";
import { run, start, type Machine, type RunOptions } from "./run";

/** Comes before what a program prints, because a login shell can say something first. */
const mark = "w-code:out\n";
const folder = "$HOME/.w-code-bun/devices";
// No single quotes in here: a script can be an argument between two of them.
const setup = `export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
if [ -z "$ANDROID_HOME" ]; then for d in "$ANDROID_SDK_ROOT" "$HOME/Library/Android/sdk" "$HOME/Android/Sdk"; do
if [ -n "$d" ] && [ -d "$d" ]; then export ANDROID_HOME="$d"; break; fi; done; fi
if [ -n "$ANDROID_HOME" ]; then export PATH="$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH"; fi
`;
const programs = { adb: "adb", emulator: "emulator", serveSim: "serve-sim" };

function freePort() {
  const socket = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const { port } = socket;
  socket.stop(true);
  return port;
}
/** Lets few through at a time, because sshd turns away many logins at once. */
function limit(free: number) {
  const waiting: (() => void)[] = [];
  return async <T>(work: () => Promise<T>) => {
    if (free) free--;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await work();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else free++;
    }
  };
}

/** `ssh` is the start of the command, which tests replace. */
export function sshMachine(target: string, ssh = ["ssh"], identityFile?: string): Machine {
  const identity = identityFile ? ["-i", identityFile] : [];
  const turn = limit(5);
  const placed = new Map<string, Promise<string>>();
  const login = (command: string, options: string[] = []) => [
    ...ssh,
    ...sshArgs(target, [...identity, ...options], command),
  ];
  const script = (text: string) => new TextEncoder().encode(setup + text + "\n");

  /** Runs a command line of the login shell there and returns what came after the mark. */
  async function ask(command: string, stdin: Uint8Array, timeout = 20000) {
    // The way there takes time too.
    const options: RunOptions = { stdin, timeout: timeout + 15000 };
    const output = await turn(() => run(login(command), options));
    const at = output.stdout.indexOf(mark);
    if (at >= 0) return { ...output, stdout: output.stdout.subarray(at + mark.length) };
    throw Error(
      output.code === 255
        ? sshProblem(target, output.stderr)
        : `${target} has no POSIX shell. Devices over SSH need a Mac or Linux there.`,
    );
  }
  const shell = (text: string, timeout?: number) => ask("sh -s", script(text), timeout);
  /** Goes without input, so W Code can close meanwhile. */
  const leave = (text: string) => run(login(`sh -c '${setup}${text}'`), { leaving: true });

  return {
    async run(command, { timeout, leaving } = {}) {
      if (!leaving) return shell(`echo w-code:out; exec ${shellLine(command)} </dev/null`, timeout);
      if (/['"\\$`]/.test(command.join(""))) throw Error("This command cannot be sent while closing.");
      return leave(command.map((word) => `"${word}"`).join(" "));
    },
    start: (command) => start(login("sh -s"), script(`exec ${shellLine(command)} </dev/null`)),
    async forward(port) {
      const local = freePort();
      const way = ["-L", `127.0.0.1:${local}:127.0.0.1:${port}`, "-o", "ExitOnForwardFailure=yes"];
      // ssh listens before it runs the command, so its answer says that the way is open.
      const child = Bun.spawn(login("echo w-code:out; cat", way), {
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
        env: process.env,
        windowsHide: true,
      });
      const late = setTimeout(() => child.kill(), 30000);
      const errors = new Response(child.stderr).text();
      const reader = child.stdout.getReader();
      let said = "";
      while (!said.includes("w-code:out")) {
        const { done, value } = await reader.read();
        if (done) {
          clearTimeout(late);
          throw Error(sshProblem(target, await errors));
        }
        said += Buffer.from(value).toString();
      }
      clearTimeout(late);
      return { port: local, stop: () => child.kill() };
    },
    place(file) {
      let place = placed.get(file);
      if (!place) {
        const name = basename(file);
        const command =
          `umask 077; d="${folder}"; mkdir -p "$d" && cat > "$d/${name}.$$" && ` +
          `mv "$d/${name}.$$" "$d/${name}" && echo w-code:out && echo "$d/${name}"`;
        place = readFile(file).then(async (data) => {
          const { stdout } = await ask(`sh -c '${command}'`, data, 60000);
          return stdout.toString().trim();
        });
        placed.set(file, place);
        place.catch(() => placed.delete(file));
      }
      return place;
    },
    async isLocal() {
      const result = await run([...ssh, ...sshArgs(target, ["-G", ...identity])], { timeout: 5000 });
      if (result.code) return false;
      const config = result.stdout.toString();
      if (!/^port 22\s*$/m.test(config) || /^proxy(command|jump) (?!none\s*$)/m.test(config))
        return false;
      const host = /^hostname (\S+)/m.exec(config)?.[1];
      if (!host) return false;
      const own = new Set(
        Object.values(networkInterfaces()).flatMap(
          (entries) => entries?.map((entry) => entry.address) ?? [],
        ),
      );
      const addresses = await Promise.race([
        lookup(host, { all: true }),
        Bun.sleep(2000).then(() => []),
      ]);
      return (
        addresses.length > 0 &&
        addresses.every(
          ({ address }) => own.has(address) || address === "::1" || address.startsWith("127."),
        )
      );
    },
    async probe() {
      const { stdout } = await shell(
        `echo w-code:out; echo "system $(uname -s)"; for p in ${Object.values(programs).join(" ")}; do ` +
          `f=$(command -v $p) && echo "$p $f"; done; exit 0`,
      );
      const found = Object.fromEntries(
        stdout
          .toString()
          .split(/\r?\n/)
          .map((line) => [line.split(" ", 1)[0], line.slice(line.indexOf(" ") + 1)]),
      );
      return {
        platform: found.system === "Darwin" ? "darwin" : "linux",
        tools: Object.fromEntries(
          Object.entries(programs).map(([key, program]) => [key, found[program]]),
        ),
      };
    },
    async adbRuns() {
      const { stdout } = await shell(
        `echo w-code:out; ps -A -o args= | grep -q "[f]ork-server server" && echo runs; exit 0`,
      );
      return stdout.includes("runs");
    },
    launch(command, ended) {
      const file = `${folder}/${crypto.randomUUID()}`;
      let over = false;
      // Without a hangup signal it outlives a connection that breaks.
      const program = start(
        login("sh -s"),
        script(
          `f="${file}"; mkdir -p "${folder}"; nohup ${shellLine(command)} >"$f.log" 2>&1 </dev/null & p=$!; ` +
            `echo $p >"${file}.pid"; wait $p; f="${file}"; ` +
            `grep -E "PANIC|FATAL|ERROR" "$f.log" || tail -n 1 "$f.log"; rm -f "$f.log" "$f.pid"`,
        ),
      );
      void program.ended.then((said) => {
        over = true;
        ended(said);
      });
      return () => {
        if (!over) void leave(`kill "$(cat "${file}.pid")"`);
      };
    },
  };
}
