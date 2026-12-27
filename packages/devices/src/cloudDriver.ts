import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { DeviceAction } from ".";
import type { Driver } from "./run";
import { bunPath } from "./toolchain";

/** Keep remote credentials out of argv, the workspace, and CLI diagnostics returned to clients. */
export async function remoteAgent(
  root: string,
  entry: string,
  daemonBaseUrl: string,
  daemonAuthToken: string,
) {
  const session = "wc-" + crypto.randomUUID();
  await mkdir(root, { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(join(root, "session-"));
  const file = join(dir, "agent-device.json");
  const clear = () => rm(dir, { recursive: true, force: true });
  await writeFile(file, JSON.stringify({ daemonBaseUrl, daemonAuthToken, stateDir: dir }), {
    mode: 0o600,
  }).catch(async (e) => {
    await clear();
    throw e;
  });
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("AGENT_DEVICE_")),
  );
  async function run(...args: string[]) {
    const child = Bun.spawn(
      [bunPath(), entry, "--session", session, "--config", file, "--json", ...args],
      {
        cwd: dir,
        env: { ...env, AGENT_DEVICE_NO_UPDATE_NOTIFIER: "1" },
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
        timeout: args[0] === "open" ? 420000 : 120000,
      },
    );
    const [code, output] = await Promise.all([child.exited, new Response(child.stdout).text()]);
    if (code !== 0)
      throw Error("agent-device " + args[0] + " failed. Check the remote device and try again.");
    return output;
  }
  let width = 0,
    height = 0;
  async function screenshot() {
    const path = join(dir, crypto.randomUUID() + ".png");
    try {
      await run("screenshot", path, "--no-stabilize");
      const image = await readFile(path);
      if (image.toString("ascii", 1, 4) !== "PNG") throw Error("Invalid remote screenshot.");
      width = image.readUInt32BE(16);
      height = image.readUInt32BE(20);
      return image;
    } finally {
      await rm(path, { force: true });
    }
  }
  async function act(action: DeviceAction) {
    const point = (x: number, y: number) => [
      String(Math.round(((width - 1) * x) / 1000)),
      String(Math.round(((height - 1) * y) / 1000)),
    ];
    switch (action.type) {
      case "tap":
      case "longPress":
      case "swipe":
        if (!width) await screenshot();
        return action.type === "swipe"
          ? run("swipe", ...point(action.x, action.y), ...point(action.toX, action.toY))
          : run(action.type === "tap" ? "press" : "longpress", ...point(action.x, action.y));
      case "text":
        return run("type", "--", action.text);
      case "launch":
        return run("open", action.app);
      case "terminate":
        return run("close", action.app);
      case "openLink":
        return run("open", action.url);
      case "key":
        if (action.key === "enter") return run("keyboard", "enter");
        if (["home", "back", "recents"].includes(action.key))
          return run(action.key === "recents" ? "app-switcher" : action.key);
        break;
      case "appearance":
        return run("settings", "appearance", action.dark ? "dark" : "light");
      case "location":
        return run("settings", "location", "set", String(action.latitude), String(action.longitude));
      case "network":
        return run("settings", "airplane", action.on ? "off" : "on");
      case "reduceMotion":
        return run("settings", "animations", action.on ? "off" : "on");
      case "textSize":
        return run(
          "settings",
          "text-size",
          { small: "small", default: "large", large: "extra-large", xlarge: "extra-extra-large" }[
            action.size
          ],
        );
      case "permission":
        return run(
          "settings",
          "permission",
          action.grant ? "grant" : "deny",
          action.permission,
          "--app",
          action.app,
        );
      case "rotate":
        return run(
          "orientation",
          {
            portrait: "portrait",
            landscape: "landscape-left",
            landscapeRight: "landscape-right",
            portraitUpsideDown: "portrait-upside-down",
          }[action.to],
        );
    }
    throw Error("This input is unavailable on remote devices.");
  }
  const controls: Omit<Driver, "stop"> = {
    screenshot,
    act,
    tree: () => run("snapshot", "-i"),
    async detail() {
      const result = JSON.parse(await run("appstate"));
      return { app: result.data?.bundleId ?? result.data?.packageName };
    },
  };
  return {
    run,
    controls,
    clear,
    async lease() {
      const { leaseId } = await Bun.file(join(dir, "remote-connections", session + ".json")).json();
      if (typeof leaseId !== "string" || !leaseId) throw Error("Simlock recorded no lease.");
      return "leases/" + encodeURIComponent(leaseId);
    },
  };
}
