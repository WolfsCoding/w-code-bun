import { Effect } from "effect";
import type { AccountView, ConnectSnapshot } from "./types";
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
      notifications: { enabled: boolean };
      liveActivities: { enabled: boolean };
    }[]
  >;
  requests: (
    signal?: AbortSignal,
  ) => Promise<{ reported: { hostName: string }; status: string; expiresAt: string }[]>;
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
export function readAccount(reader: RelayReader): Effect.Effect<AccountView> {
  return Effect.all(
    [
      Effect.tryPromise((signal) => reader.environments(signal)),
      Effect.tryPromise((signal) => reader.devices(signal)),
      Effect.tryPromise((signal) => reader.requests(signal)),
    ],
    { concurrency: "unbounded" },
  ).pipe(
    Effect.flatMap(([environments, devices, requests]) =>
      Effect.try((): AccountView => {
        if (!current(reader)) return { phase: "signedOut" };
        if (new Set(environments.map((item) => item.environmentId)).size !== environments.length)
          throw Error();
        return {
          phase: "ready",
          name: label(reader.name),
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
          })),
          requests: requests
            .filter(
              (item) =>
                ["pending", "approved"].includes(item.status) && Date.parse(item.expiresAt) > Date.now(),
            )
            .map((item) => ({
              label: label(item.reported.hostName),
              approved: item.status === "approved",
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
