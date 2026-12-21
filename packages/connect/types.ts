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
export type AccountView =
  | { phase: "signedOut" | "error" }
  | {
      phase: "ready";
      name: string;
      registrations: { label: string; linkedAt: string; managed: boolean }[];
      devices: { label: string; platform: string; push: boolean; live: boolean }[];
      requests: { label: string; approved: boolean }[];
    };
export type ConnectSnapshot = {
  account: AccountView;
  desktop: boolean;
  label: string;
  visible: boolean;
  nearby: { id: string; label: string }[];
  routes: string[];
  machines: Machine[];
  clients: Client[];
  activity: number;
};
export type ConnectAction =
  | { type: "snapshot" | "refresh" | "revokeOthers" }
  | { type: "share"; value: boolean }
  | { type: "rename"; label: string }
  | {
      type: "add" | "request" | "approve" | "deny" | "revoke" | "forget" | "reconnect" | "pause" | "pin";
      id: string;
    };
