import type { Preferences } from "./index";

export const profiles = {
  balanced: {
    gitFetchSeconds: 30,
    providerCheckSeconds: 300,
    powerActiveSeconds: 30,
    powerIdleSeconds: 300,
    pauseWhenHostLocked: true,
    pauseWhenHostLowPower: true,
    pauseWhenClientLowPower: true,
    pauseWhenOnBattery: false,
  },
  performance: {
    gitFetchSeconds: 15,
    providerCheckSeconds: 60,
    powerActiveSeconds: 30,
    powerIdleSeconds: 120,
    pauseWhenHostLocked: true,
    pauseWhenHostLowPower: false,
    pauseWhenClientLowPower: false,
    pauseWhenOnBattery: false,
  },
  "battery-saver": {
    gitFetchSeconds: 0,
    providerCheckSeconds: 900,
    powerActiveSeconds: 60,
    powerIdleSeconds: 600,
    pauseWhenHostLocked: true,
    pauseWhenHostLowPower: true,
    pauseWhenClientLowPower: true,
    pauseWhenOnBattery: true,
  },
};
export type Profile = keyof typeof profiles;
type Key = keyof typeof profiles.balanced;
export const backgroundKeys = Object.keys(profiles.balanced) as Key[];
export const maintenanceKeys = [
  "providerUpdateChecks",
  "continueAfterRestart",
  "keepAwake",
  "backgroundProfile",
  ...backgroundKeys,
  "browserArtifactsAfterDays",
  "logsAfterDays",
  "agentFeedback",
] as const satisfies readonly (keyof Preferences)[];
export function customized(prefs: Preferences) {
  return backgroundKeys.filter((key) => prefs[key] !== profiles[prefs.backgroundProfile][key]);
}

// Selecting a preset replaces every override. Changing the shared policy in Advanced keeps them.
export function backgroundPatch(profile: Profile, keep?: Preferences) {
  const overrides = keep ? Object.fromEntries(customized(keep).map((key) => [key, keep[key]])) : {};
  return { backgroundProfile: profile, ...profiles[profile], ...overrides };
}

export type Power = { locked?: boolean; lowPower?: boolean; onBattery?: boolean };
export function allowBackground(prefs: Preferences, foreground: boolean, host: Power, client: Power) {
  return (
    (foreground || prefs.backgroundProfile === "performance") &&
    !(prefs.pauseWhenHostLocked && host.locked) &&
    !(prefs.pauseWhenHostLowPower && host.lowPower) &&
    !(prefs.pauseWhenClientLowPower && client.lowPower) &&
    !(prefs.pauseWhenOnBattery && (host.onBattery || client.onBattery))
  );
}
