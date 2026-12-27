export type Presence =
  | "online"
  | "offline"
  | "unsupported"
  | "changed"
  | "pending"
  | "denied"
  | "expired"
  | "revoked"
  | "paused"
  | "unchecked";
export type Machine = {
  id: string;
  label: string;
  route: string;
  kind: "window" | "runtime";
  pinned: boolean;
  status: Presence;
  activity?: number;
  confirmation?: string;
};
export type Client = { id: string; label: string; confirmation: string; approved: boolean };
export type Profile = { name: string; email?: string; picture?: string };
export type ProfilePage = "mobile-clients" | "w-connect";
export type AccountView =
  | { phase: "signedOut" | "loading" | "error" }
  | {
      phase: "ready";
      name: string;
      registrations: { label: string; linkedAt: string; managed: boolean }[];
      devices: {
        label: string;
        platform: string;
        push: boolean;
        live: boolean;
        iosMajorVersion?: number;
        appVersion?: string;
        updatedAt?: string;
        alerts?: string[];
      }[];
      requests: { label: string; approved: boolean; reported?: string; createdAt?: string }[];
      tunnelLimit?: number;
    };
export type ConnectSnapshot = {
  account: AccountView;
  /** Set when this host can sign in. The frame is the account page on its own origin. */
  signIn?: { frame: string; profile?: Profile };
  desktop: boolean;
  label: string;
  visible: boolean;
  nearby: { id: string; label: string }[];
  routes: string[];
  machines: Machine[];
  clients: Client[];
  requestsMutedUntil?: number;
  activity: number;
};
export type ConnectAction =
  | { type: "snapshot" | "refresh" | "refreshAccount" | "muteRequests" | "revokeOthers" | "signOut" }
  | { type: "share"; value: boolean }
  | { type: "rename"; label: string }
  | {
      type: "add" | "request" | "approve" | "deny" | "revoke" | "forget" | "reconnect" | "pause" | "pin";
      id: string;
    };
