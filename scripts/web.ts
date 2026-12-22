import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { startWebWorkbench } from "../packages/host/webWorkbench";
import { desktopAccount } from "../packages/connect/desktop";
const profile = process.env.WCB_PROFILE || join(homedir(), ".w-code-bun");
mkdirSync(profile, { recursive: true, mode: 0o700 });
const host = startWebWorkbench({
  connect: {
    ports: process.env.WCB_CONNECT_PORTS,
    account: desktopAccount(profile, resolve("dist")),
  },
  root: resolve(process.argv[2] || "."),
  assets: resolve("dist"),
  terminal: true,
  database: join(profile, "web.sqlite"),
});
console.log("Keep this URL private. Anyone with it can run commands as your user.\n" + host.url);
process.once("SIGINT", async () => {
  await host.close();
  process.exit(0);
});
