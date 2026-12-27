export type DeviceToolKind = "hub" | "agent";
export type DeviceVersions = Record<
  DeviceToolKind,
  {
    requiredVersion: string;
    installedVersions: string[];
    runningVersion?: string;
  }
>;

export type ExpoSource = {
  kind: "expo";
  appId?: string;
  maxConcurrentSessions: number;
  maxSessionMinutes: number;
  idleMinutes: number;
};
export type SimlockSource = {
  kind: "simlock";
  gatewayUrl: string;
  maxLeases: number;
  maxLeaseMinutes: number;
};
export type SourceDraft = (ExpoSource | SimlockSource) & { name: string };
export type CloudSource = SourceDraft & { id: string; hasToken: boolean };
export type SourceIdentity = {
  signedInAs: string;
  via: "settings" | "env" | "eas-login";
  apps?: { id: string; fullName: string }[];
};
export type SourceMethods = {
  deviceSources: () => { sources: CloudSource[]; gatewayUrl?: string };
  // Omitted keeps the stored token. An empty string explicitly clears it.
  saveDeviceSource: (draft: SourceDraft, id?: string, token?: string, newId?: string) => CloudSource[];
  removeDeviceSource: (id: string) => CloudSource[];
  checkDeviceSource: (draft: SourceDraft, id?: string, token?: string) => SourceIdentity;
};
export function gatewayOrigin(input: string) {
  try {
    const url = new URL(input);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    )
      return;
    return url.origin;
  } catch {
    return;
  }
}
export const expoProject = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export function sourceProblem(draft: SourceDraft) {
  const within = (value: number, min: number, max: number) =>
    Number.isInteger(value) && value >= min && value <= max;
  if (typeof draft?.name !== "string" || !draft.name.trim() || draft.name.length > 80)
    return "Give the host a label.";
  if (draft.kind === "expo") {
    if (draft.appId !== undefined && (typeof draft.appId !== "string" || !expoProject.test(draft.appId)))
      return "Choose an Expo project.";
    if (
      !within(draft.maxConcurrentSessions, 1, 20) ||
      !within(draft.maxSessionMinutes, 1, 115) ||
      !within(draft.idleMinutes, 1, 60)
    )
      return "Give the host a label and limits within the ranges shown.";
    if (draft.idleMinutes >= draft.maxSessionMinutes)
      return "Idle minutes must be smaller than session minutes.";
  } else if (draft.kind === "simlock") {
    if (typeof draft.gatewayUrl !== "string" || !gatewayOrigin(draft.gatewayUrl))
      return "Enter the gateway's origin, such as https://gateway.example.ts.net:4700.";
    if (!within(draft.maxLeases, 1, 20) || !within(draft.maxLeaseMinutes, 5, 240))
      return "Keep the limits within the ranges shown.";
  } else return "Unknown device source.";
}
