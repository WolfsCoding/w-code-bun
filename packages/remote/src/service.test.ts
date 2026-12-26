import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Fiber } from "effect";
import {
  BackgroundService,
  backgroundService,
  launchAgent,
  scheduledTask,
  systemdUnit,
  type Machine,
} from "./service";

// Nothing here registers a service. The commands go to a fake and the files to a temporary home.
let home = "";
let calls: string[] = [];
let answer = (_: string) => ({ code: 0, stdout: "", stderr: "" });
/** What the task file held while Task Scheduler could read it. */
let task: Buffer | undefined;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "wcb-service-"));
  calls = [];
  task = undefined;
  answer = () => ({ code: 0, stdout: "", stderr: "" });
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function machine(platform: NodeJS.Platform, env: Machine["env"] = {}): Machine {
  return {
    platform,
    home,
    env: { PATH: "/opt/agents/bin:/usr/bin", ...env },
    uid: 501,
    run: async (command, args) => {
      const line = [command, ...args].join(" ");
      calls.push(line);
      const file = args[args.indexOf("/XML") + 1];
      if (args.includes("/XML")) task = readFileSync(file);
      return answer(line);
    },
  };
}
const plan = () => ({
  program: ["/opt/bun", "/opt/w code/cli/main.js"],
  profile: home,
  log: join(home, "host.log"),
});

test("Linux gets a user unit that finds the agents and starts again", async () => {
  const service = backgroundService(machine("linux"), plan());
  expect(await service.installed()).toBeFalse();
  await service.install();
  const file = join(home, ".config/systemd/user/w-code.service");
  const text = readFileSync(file, "utf8");
  expect(text).toContain(
    'ExecStart="/opt/bun" "/opt/w code/cli/main.js" "serve" "--service" "--profile"',
  );
  expect(text).toContain('Environment="PATH=/opt/agents/bin:/usr/bin"');
  expect(text).toContain("Restart=always");
  expect(calls).toEqual([
    "systemctl --user daemon-reload",
    "systemctl --user enable w-code.service",
    "systemctl --user restart w-code.service",
  ]);
  expect(await service.installed()).toBeTrue();
  await service.uninstall();
  expect(existsSync(file)).toBeFalse();
  expect(calls.slice(3)).toEqual([
    "systemctl --user disable --now w-code.service",
    "systemctl --user daemon-reload",
  ]);
  // Nothing is left to remove, so nothing runs.
  await service.uninstall();
  expect(calls).toHaveLength(5);
});

test("macOS gets a launch agent", async () => {
  const service = backgroundService(machine("darwin"), plan());
  await service.install();
  const file = join(home, "Library/LaunchAgents/dev.wcode.bun.service.plist");
  expect(readFileSync(file, "utf8")).toContain("<string>/opt/w code/cli/main.js</string>");
  expect(calls).toEqual([
    "launchctl bootout --wait gui/501/dev.wcode.bun.service",
    "launchctl enable gui/501/dev.wcode.bun.service",
    "launchctl bootstrap gui/501 " + file,
  ]);
  await service.uninstall();
  expect(existsSync(file)).toBeFalse();
});

test("Windows gets a task of this user, in the encoding Task Scheduler reads", async () => {
  const env = { USERDOMAIN: "STUDIO", USERNAME: "ada", SystemRoot: "C:\\Windows" };
  const service = backgroundService(machine("win32", env), plan());
  await service.install();
  const tool = "C:\\Windows\\System32\\schtasks.exe";
  const file = join(home, "service-task.xml");
  expect(calls).toEqual([
    `${tool} /Create /XML ${file} /TN w-code-STUDIO-ada /F`,
    `${tool} /Run /TN w-code-STUDIO-ada`,
  ]);
  expect([...task!.subarray(0, 2)]).toEqual([0xff, 0xfe]);
  const text = task!.toString("utf16le");
  expect(text).toContain("<UserId>STUDIO\\ada</UserId>");
  expect(text).toContain("<RunLevel>LeastPrivilege</RunLevel>");
  expect(text).toContain('--headless "/opt/bun" "/opt/w code/cli/main.js" "serve" "--service"');
  expect(existsSync(file)).toBeFalse();
  // It is gone already.
  answer = () => ({ code: 1, stdout: "", stderr: "not found" });
  expect(await service.installed()).toBeFalse();
  await service.uninstall();
  expect(calls.some((line) => line.includes("/Delete"))).toBeFalse();
});

test("a refused step is reported and leaves no task file", async () => {
  answer = () => ({ code: 1, stdout: "", stderr: "ERROR: Access is denied." });
  const service = backgroundService(machine("win32", { USERNAME: "ada" }), plan());
  await expect(service.install()).rejects.toThrow("Access is denied");
  expect(existsSync(join(home, "service-task.xml"))).toBeFalse();
});

test("odd paths stay one argument and cannot add lines or tags", () => {
  const odd = { program: ["C:\\Bun & <Co>\\"], profile: 'a"b', log: "100%$HOME" };
  expect(systemdUnit(odd, "/bin")).toContain(
    `ExecStart="C:\\\\Bun & <Co>\\\\" "serve" "--service" "--profile" "a\\"b" "--log" "100%%$$HOME"`,
  );
  expect(launchAgent(odd, "/bin", "/")).toContain("<string>C:\\Bun &amp; &lt;Co&gt;\\</string>");
  const text = scheduledTask({ ...odd, profile: "p" }, "ada", "C:\\", "conhost.exe");
  expect(text).toContain('--headless "C:\\Bun &amp; &lt;Co&gt;\\\\" "serve"');
});

test("interruption stops registration and removes the temporary task file", async () => {
  const started = Promise.withResolvers<AbortSignal>();
  const layer = BackgroundService.layer(
    {
      ...machine("win32"),
      run: (_command, _args, options) => {
        started.resolve(options!.signal!);
        return new Promise(() => {});
      },
    },
    plan(),
  );
  const fiber = Effect.runFork(
    Effect.gen(function* () {
      const service = yield* BackgroundService;
      yield* service.install;
    }).pipe(Effect.provide(layer)),
  );
  const signal = await started.promise;
  const path = join(home, "service-task.xml");
  expect(existsSync(path)).toBeTrue();
  await Effect.runPromise(Fiber.interrupt(fiber));
  expect(signal.aborted).toBeTrue();
  expect(existsSync(path)).toBeFalse();
});
