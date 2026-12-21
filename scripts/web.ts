import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { startWebWorkbench } from "../packages/host/webWorkbench";
const profile = join(homedir(), ".w-code-bun");
mkdirSync(profile, { recursive: true, mode: 0o700 });
const host = startWebWorkbench({
  connect: { ports: process.env.WCB_CONNECT_PORTS },
  root: resolve(process.argv[2] || "."),
  assets: resolve("dist"),
  database: join(profile, "web.sqlite"),
});
console.log("Open this private URL locally. Anyone with it can control this workspace.\n" + host.url);
process.once("SIGINT", () => {
  host.close();
  process.exit(0);
});
