import { appendFileSync } from "node:fs";
import { chmod, mkdir } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { join, resolve } from "node:path";

// Stands in for ssh and for the machine it reaches, which is this one with another home folder.
// Commands run in a real shell, and -L forwards a real port. "studio" lets everyone in.

export const sh = Bun.which("sh");
const forward = (path: string) => path.replaceAll("\\", "/");

/** Prepares a home with an Android SDK whose tools are those of fake-android.ts. */
export async function fakeStudio(dir: string) {
  const home = join(dir, "home");
  for (const [folder, tool] of [
    ["platform-tools", "adb"],
    ["emulator", "emulator"],
  ]) {
    await mkdir(join(home, "Android/Sdk", folder), { recursive: true });
    const file = join(home, "Android/Sdk", folder, tool);
    const script = forward(resolve(import.meta.dir, "fake-android.ts"));
    await Bun.write(
      file,
      `#!/bin/sh\nexport FAKE_TOOL=${tool} MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL="*"\n` +
        `exec "${forward(process.execPath)}" "${script}" "$@"\n`,
    );
    await chmod(file, 0o755);
  }
  Object.assign(process.env, {
    FAKE_SSH_HOME: home,
    FAKE_SSH_LOG: join(dir, "ssh.log"),
    FAKE_ANDROID: join(dir, "android"),
  });
  return {
    home,
    ssh: [process.execPath, resolve(import.meta.dir, "fake-ssh.ts")],
    /** The hosts of every login so far. */
    logins: async () =>
      (
        await Bun.file(join(dir, "ssh.log"))
          .text()
          .catch(() => "")
      )
        .split("\n")
        .filter(Boolean),
  };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--");
  const [host, command] = args.slice(at + 1);
  appendFileSync(process.env.FAKE_SSH_LOG!, host + "\n");
  function fail(text: string): never {
    console.error(text);
    process.exit(255);
  }
  if (/away/.test(host)) fail("ssh: connect to host away port 22: Connection timed out");
  if (/stranger/.test(host)) fail("stranger@studio: Permission denied (publickey).");
  if (/windows/.test(host)) {
    console.error("'sh' is not recognized as an internal or external command.");
    process.exit(1);
  }
  const way = args.slice(0, at).indexOf("-L");
  if (way >= 0) {
    const [, local, , remote] = args[way + 1].split(":");
    const server = createServer((near) => {
      const far = connect(Number(remote), "127.0.0.1");
      near.pipe(far).pipe(near);
      near.on("error", () => far.destroy());
      far.on("error", () => near.destroy());
      near.on("close", () => far.destroy());
      far.on("close", () => near.destroy());
    });
    await new Promise<void>((done) => server.listen(Number(local), "127.0.0.1", done));
  }
  // Some login shells greet everyone.
  process.stdout.write("Welcome to studio\n");
  const { ANDROID_HOME: _, ANDROID_SDK_ROOT: _root, ...env } = process.env;
  const child = Bun.spawn([sh!, "-c", command], {
    stdio: ["inherit", "inherit", "inherit"],
    env: { ...env, HOME: process.env.FAKE_SSH_HOME },
    windowsHide: true,
  });
  process.exit(await child.exited);
}
