import { dlopen } from "bun:ffi";
import { readFile, readdir } from "node:fs/promises";
import type { Power } from "@w-code/preferences/background";

function windowsPower() {
  const kernel = dlopen("kernel32.dll", { GetSystemPowerStatus: { args: ["ptr"], returns: "i32" } });
  const user = dlopen("user32.dll", {
    OpenInputDesktop: { args: ["u32", "i32", "u32"], returns: "ptr" },
    CloseDesktop: { args: ["ptr"], returns: "i32" },
    GetUserObjectInformationW: { args: ["ptr", "i32", "ptr", "u32", "ptr"], returns: "i32" },
  });
  return () => {
    const data = new Uint8Array(12);
    const ok = kernel.symbols.GetSystemPowerStatus(data);
    // The secure lock screen either denies read access or uses the Winlogon desktop.
    const desktop = user.symbols.OpenInputDesktop(0, 0, 1);
    const name = new Uint16Array(256);
    const locked =
      !desktop ||
      (!!user.symbols.GetUserObjectInformationW(desktop, 2, name, name.byteLength, new Uint32Array(1)) &&
        String.fromCharCode(...name).startsWith("Winlogon"));
    if (desktop) user.symbols.CloseDesktop(desktop);
    return { locked, ...(ok ? { onBattery: data[0] === 0, lowPower: data[3] === 1 } : {}) };
  };
}
let windows: ReturnType<typeof windowsPower> | undefined;
async function output(...cmd: string[]) {
  try {
    const child = Bun.spawn(cmd, { stdout: "pipe", stderr: "ignore", timeout: 2500 });
    return await new Response(child.stdout).text();
  } catch {
    return "";
  }
}
export async function hostPower(): Promise<Power> {
  if (process.platform === "win32") return (windows ??= windowsPower())();
  if (process.platform === "darwin") {
    const [battery, profile, session] = await Promise.all([
      output("pmset", "-g", "batt"),
      output("pmset", "-g"),
      output("ioreg", "-n", "Root", "-d1"),
    ]);
    return {
      onBattery: battery.includes("Battery Power"),
      lowPower: /lowpowermode\s+1/.test(profile),
      locked: /"CGSSessionScreenIsLocked"\s*=\s*Yes/.test(session),
    };
  }
  const folder = "/sys/class/power_supply";
  const names = await readdir(folder).catch(() => []);
  const states = await Promise.all(
    names.map((name) => readFile(folder + "/" + name + "/status", "utf8").catch(() => "")),
  );
  const [profile, lock] = await Promise.all([
    output("powerprofilesctl", "get"),
    output("loginctl", "show-session", "self", "-p", "LockedHint"),
  ]);
  return {
    onBattery: states.some((value) => value.trim() === "Discharging"),
    lowPower: profile.trim() === "power-saver",
    locked: lock.includes("LockedHint=yes"),
  };
}
