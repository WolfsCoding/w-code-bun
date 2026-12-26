import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { startHost } from "@w-code/server";
import { agentConfigs } from "@w-code/server/agents/agentConfigs";
import { desktopAccount } from "@w-code/server/system/desktopAccount";
import { osSecrets } from "@w-code/connect/secrets";
import { readPolicy } from "@w-code/policy/read";
import { repoPath } from "@w-code/testing/repo";
const profile = process.env.WCB_PROFILE || join(homedir(), ".w-code-bun");
mkdirSync(profile, { recursive: true, mode: 0o700 });
const database = join(profile, "web.sqlite");
// This runs from source, so it can also try out a policy that is not installed.
const file = process.env.WCB_DEV_POLICY;
const policy = readPolicy(file ? { file } : undefined);
// A folder argument joins the project list. Without one the saved projects open.
const host = startHost({
  connect: {
    ports: process.env.WCB_CONNECT_PORTS,
    account: desktopAccount(profile, repoPath("dist"), database),
  },
  root: process.argv[2] ? resolve(process.argv[2]) : undefined,
  assets: repoPath("dist"),
  terminal: true,
  browser: join(profile, "browser"),
  remote: { profile },
  mcpSecrets: (key) => osSecrets(profile, "mcp-" + key),
  agentConfigs: agentConfigs(),
  forges: { secrets: (key) => osSecrets(profile, "forge-" + key) },
  database,
  policy,
});
console.log("Keep this URL private. Anyone with it can run commands as your user.\n" + host.url);
process.once("SIGINT", async () => {
  await host.close();
  process.exit(0);
});
