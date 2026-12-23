import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { startHost } from "../packages/host";
import { agentConfigs } from "../packages/host/agentConfigs";
import { desktopAccount } from "../packages/connect/desktop";
import { osSecrets } from "../packages/connect/secrets";
const profile = process.env.WCB_PROFILE || join(homedir(), ".w-code-bun");
mkdirSync(profile, { recursive: true, mode: 0o700 });
const database = join(profile, "web.sqlite");
// A folder argument joins the project list. Without one the saved projects open.
const host = startHost({
  connect: {
    ports: process.env.WCB_CONNECT_PORTS,
    account: desktopAccount(profile, resolve("dist"), database),
  },
  root: process.argv[2] ? resolve(process.argv[2]) : undefined,
  assets: resolve("dist"),
  terminal: true,
  browser: join(profile, "browser"),
  remote: { profile },
  mcpSecrets: (key) => osSecrets(profile, "mcp-" + key),
  agentConfigs: agentConfigs(),
  forges: { secrets: (key) => osSecrets(profile, "forge-" + key) },
  database,
});
console.log("Keep this URL private. Anyone with it can run commands as your user.\n" + host.url);
process.once("SIGINT", async () => {
  await host.close();
  process.exit(0);
});
