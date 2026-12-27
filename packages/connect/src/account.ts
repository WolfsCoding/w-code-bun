import { Effect } from "effect";
import type { AccountView, ConnectSnapshot, ProfilePage } from "./types";
import { validLabel } from "./descriptor";

/** The signed-in account of this process. Each session gets its own reader. */
export type AccountSource = {
  /** Origin of the account page the workbench frames for sign-in. */
  origin?: string;
  reader: () => RelayReader | undefined;
  signIn?: () => NonNullable<ConnectSnapshot["signIn"]>;
  signOut?: () => Promise<void>;
};

// A trusted host owns authentication and supplies a session-scoped, read-only relay.
// Never pass relay responses, endpoint URLs, host keys or account identifiers to the UI.
export type RelayReader = {
  name: string;
  current: () => boolean;
  environments: (signal?: AbortSignal) => Promise<
    {
      environmentId: string;
      label: string;
      linkedAt: string;
      endpoint: { providerKind: string };
    }[]
  >;
  devices: (signal?: AbortSignal) => Promise<
    {
      label: string;
      platform: string;
      iosMajorVersion?: number | null;
      appVersion?: string | null;
      updatedAt?: string;
      notifications: {
        enabled: boolean;
        notifyOnApproval?: boolean;
        notifyOnInput?: boolean;
        notifyOnCompletion?: boolean;
        notifyOnFailure?: boolean;
      };
      liveActivities: { enabled: boolean };
    }[]
  >;
  requests: (signal?: AbortSignal) => Promise<
    {
      reported: { hostName: string; platform?: string; arch?: string; version?: string };
      status: string;
      createdAt?: string;
      expiresAt: string;
    }[]
  >;
  tunnelLimit?: (signal?: AbortSignal) => Promise<number>;
};

function label(text: string) {
  if (!validLabel(text)) throw Error();
  return text.trim();
}
export function current(reader?: RelayReader) {
  try {
    return reader?.current() === true;
  } catch {
    return false;
  }
}
const preferences = [
  ["notifyOnApproval", "approvals"],
  ["notifyOnInput", "input requests"],
  ["notifyOnCompletion", "completions"],
  ["notifyOnFailure", "failures"],
] as const;
function timestamp(value?: string) {
  if (typeof value === "string" && Number.isFinite(Date.parse(value)))
    return new Date(value).toISOString();
}

/** Only the profile dialog needs detailed device settings and the tunnel limit. */
export function readAccount(reader: RelayReader, page?: ProfilePage): Effect.Effect<AccountView> {
  const mobile = page === "mobile-clients";
  return Effect.all(
    [
      mobile ? Effect.succeed([]) : Effect.tryPromise((signal) => reader.environments(signal)),
      !page || mobile ? Effect.tryPromise((signal) => reader.devices(signal)) : Effect.succeed([]),
      mobile ? Effect.succeed([]) : Effect.tryPromise((signal) => reader.requests(signal)),
      page === "w-connect" && reader.tunnelLimit
        ? Effect.tryPromise(reader.tunnelLimit).pipe(Effect.catch(() => Effect.succeed(undefined)))
        : Effect.succeed(undefined),
    ],
    { concurrency: "unbounded" },
  ).pipe(
    Effect.flatMap(([environments, devices, requests, tunnelLimit]) =>
      Effect.try((): AccountView => {
        if (!current(reader)) return { phase: "signedOut" };
        if (new Set(environments.map((item) => item.environmentId)).size !== environments.length)
          throw Error();
        return {
          phase: "ready",
          name: label(reader.name),
          ...(tunnelLimit !== undefined && { tunnelLimit }),
          registrations: environments.map(({ label: name, linkedAt, endpoint }) => ({
            label: label(name),
            linkedAt: new Date(linkedAt).toISOString(),
            managed: endpoint.providerKind === "cloudflare_tunnel",
          })),
          devices: devices.map((item) => ({
            label: label(item.label),
            platform: item.platform === "android" ? "Android" : "iOS",
            push: item.notifications.enabled === true,
            live: item.liveActivities.enabled === true,
            ...(mobile && {
              iosMajorVersion:
                typeof item.iosMajorVersion === "number" &&
                Number.isSafeInteger(item.iosMajorVersion) &&
                item.iosMajorVersion > 0
                  ? item.iosMajorVersion
                  : undefined,
              appVersion: validLabel(item.appVersion) ? item.appVersion : undefined,
              updatedAt: timestamp(item.updatedAt),
              alerts: preferences.every(([key]) => typeof item.notifications[key] === "boolean")
                ? preferences.flatMap(([key, text]) => (item.notifications[key] ? [text] : []))
                : undefined,
            }),
          })),
          requests: requests
            .filter(
              (item) =>
                ["pending", "approved"].includes(item.status) && Date.parse(item.expiresAt) > Date.now(),
            )
            .map((item) => ({
              label: label(item.reported.hostName),
              approved: item.status === "approved",
              ...(page && {
                reported: [item.reported.platform, item.reported.arch, item.reported.version]
                  .filter(validLabel)
                  .join(" "),
                createdAt: timestamp(item.createdAt),
              }),
            })),
        };
      }),
    ),
    Effect.catch(() => Effect.succeed({ phase: "error" } as const)),
  );
}

export function accountView(reader: RelayReader) {
  return Effect.runPromise(readAccount(reader));
}
