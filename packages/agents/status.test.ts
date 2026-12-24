import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readers, readStatusWith } from "./status";

test("reads the sign-in from what each CLI answers", () => {
  const { codex, claude } = readers;
  expect(codex.read("Logged in using ChatGPT\n")).toBe(true);
  expect(codex.read("WARNING: proceeding\nNot logged in\n")).toBe(false);
  expect(codex.read("error: unrecognized subcommand")).toBeUndefined();
  expect(claude.read('{\n "loggedIn": true, "authMethod": "claude.ai" }')).toBe(true);
  expect(claude.read('{"loggedIn": false}')).toBe(false);
  expect(claude.read("error: unknown command 'auth'")).toBeUndefined();
});

test("asks the installed CLIs only, and one that fails is installed with an unknown sign-in", async () => {
  const folder = await mkdtemp(join(tmpdir(), "wcb-status-"));
  try {
    const cli = join(folder, "cli.ts");
    await Bun.write(
      cli,
      `if (process.argv.slice(2).join(" ") !== "login status") process.exit(2);
       console.error("Not logged in");
       process.exit(1);`,
    );
    const fake = [process.execPath, cli];
    expect(await readStatusWith((provider) => (provider === "codex" ? fake : undefined))).toEqual({
      codex: { installed: true, signedIn: false },
      claude: { installed: false },
    });
    expect((await readStatusWith(() => fake)).claude).toEqual({ installed: true, signedIn: undefined });
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
