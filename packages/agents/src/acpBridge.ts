import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ReadyServer } from "@w-code/mcp";
import { valuesOf } from "@w-code/mcp";
import script from "./acpBridge.worker.js" with { type: "text" };
import { privateFolder, removeNow } from "./mcp";

/**
 * Lets an agent start W Code's own server as a program. ACP only promises that of an agent, and one
 * that outlives a turn could not be told the token of the next one.
 */
export async function appBridge() {
  const dir = await privateFolder();
  const program = join(dir, "bridge.js");
  const target = join(dir, "server.json");
  await writeFile(program, script);
  return {
    command: process.execPath,
    // Bun loads bunfig.toml and .env from the working folder, which would be the project's.
    args: [`--cwd=${dir}`, program, target],
    // A proxy of the user's has no way to this address.
    env: [{ name: "NO_PROXY", value: "127.0.0.1,localhost" }],
    /** Says where the server is and how to sign in to it, before each turn. */
    async point({ transport }: ReadyServer) {
      if (transport.type !== "http") return;
      const headers = Object.fromEntries(valuesOf(transport).map(({ name, value }) => [name, value]));
      await writeFile(target, JSON.stringify({ url: transport.url, headers }), { mode: 0o600 });
    },
    close: () => removeNow(dir),
  };
}
export type AppBridge = Awaited<ReturnType<typeof appBridge>>;
