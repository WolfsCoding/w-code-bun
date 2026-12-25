// Builds the web assets in dist/ and then the development app around them in build/.
import { resolve } from "node:path";

const app = resolve(import.meta.dir, "..");
const electrobun = resolve(
  Bun.resolveSync("electrobun/package.json", import.meta.dir),
  "../bin/electrobun.cjs",
);
for (const command of [[resolve(app, "../../scripts/build.ts")], [electrobun, "build", "--env=dev"]]) {
  const { exitCode } = Bun.spawnSync([process.execPath, ...command], {
    cwd: app,
    stdout: "inherit",
    stderr: "inherit",
  });
  if (exitCode) process.exit(exitCode);
}
