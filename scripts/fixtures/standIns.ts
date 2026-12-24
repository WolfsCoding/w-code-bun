import assert from "node:assert/strict";
import { chmod, mkdir } from "node:fs/promises";
import { delimiter, dirname, join, resolve } from "node:path";
import { withoutClis } from "../../packages/agents/fixtures/source";

/**
 * Hides the CLIs of this computer and their sign-ins from the app. gh, Claude and Codex are
 * stand-ins that are signed in to nothing. Launch the browser first, which needs the home folder.
 */
export async function standIns(profile: string) {
  withoutClis(join(profile, "home"));
  const tools = join(profile, "tools");
  await mkdir(join(profile, "home"), { recursive: true });
  await mkdir(tools, { recursive: true });
  process.env.PATH = tools + delimiter + process.env.PATH;
  const windows = process.platform === "win32";
  for (const name of ["gh", "claude", "codex"]) {
    const path = join(tools, windows ? name + ".cmd" : name);
    await Bun.write(
      path,
      windows
        ? "@echo Not signed in. 1>&2\r\n@exit /b 1\r\n"
        : "#!/bin/sh\necho Not signed in. >&2\nexit 1\n",
    );
    await chmod(path, 0o755);
    const found = Bun.which(name, { PATH: process.env.PATH });
    assert.equal(found && dirname(resolve(found)), resolve(tools), `The real ${name} is in use.`);
  }
}
