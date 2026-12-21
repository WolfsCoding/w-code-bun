import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { statSync } from "node:fs";
const folder = resolve(process.argv[2] || ".");
if (!statSync(folder).isDirectory()) throw Error("Expected a workspace folder");
const result = Bun.spawnSync([process.execPath, "run", "build"], {
  stdout: "inherit",
  stderr: "inherit",
});
if (result.exitCode) process.exit(result.exitCode);
const os = process.platform === "win32" ? "win" : process.platform === "darwin" ? "macos" : "linux";
const bin = resolve(
  "build",
  "dev-" + os + "-" + process.arch,
  os === "macos" ? "W Code Bun-dev.app/Contents/MacOS" : "WCodeBun-dev/bin",
);
const profile = resolve(process.env.WCB_PROFILE || join(homedir(), ".w-code-bun"));
const app = Bun.spawn([join(bin, os === "win" ? "launcher.exe" : "launcher")], {
  cwd: bin,
  stdout: "inherit",
  stderr: "inherit",
  env: {
    ...process.env,
    WCB_FOLDER: folder,
    WCB_PROFILE: profile,
    WEBVIEW2_USER_DATA_FOLDER: join(profile, "webview"),
  },
});
process.exit(await app.exited);
