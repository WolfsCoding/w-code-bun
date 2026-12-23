import type { Thread } from "../protocol";

/** Tailscale listens on the tailnet address, and lan on every private one. */
export type NetworkMode = "off" | "tailnet" | "lan";
/** Someone paired with this host. `machine` is W Code on another computer. */
export type Device = {
  id: string;
  name: string;
  kind: "browser" | "app" | "machine";
  created: number;
  seen: number;
};
export type PairReply = {
  token: string;
  device: Device;
  host: { id: string; label: string };
};
/** What anyone who reaches the gateway may read, at `/.well-known/w-code-bun`. */
export type HostDescriptor = { id: string; label: string; key: string; protocol: 1 };
export type Endpoint = { url: string; kind: "lan" | "tailnet" | "https" | "local" };
export type TailscaleStatus = {
  state: "missing" | "stopped" | "ready";
  name?: string;
  address?: string;
};
export type PairingCode = {
  code: string;
  expires: number;
  /** Where the code can be used, best address first. */
  links: { url: string; kind: Endpoint["kind"] | "relay"; qr: string }[];
};
export type RelayState = { url: string; state: "connecting" | "online" | "failed"; error?: string };
export type AccessSnapshot = {
  label: string;
  network: NetworkMode;
  port: number;
  endpoints: Endpoint[];
  tailscale: TailscaleStatus;
  tailscaleServe: boolean;
  relay?: RelayState;
  devices: (Device & { online: boolean })[];
  /** Why the gateway is not reachable the way it was asked to be. */
  problem?: string;
};
/** Only the app on this computer and the `w-code` command send these. */
export type AccessAction =
  | { type: "snapshot" }
  | { type: "network"; mode: NetworkMode; port?: number }
  | { type: "tailscaleServe"; on: boolean }
  | { type: "relay"; url: string; key: string }
  | { type: "relayOff" }
  | { type: "code" }
  | { type: "revoke"; id: string }
  | { type: "revokeAll" };
export type AccessReply = AccessSnapshot & { code?: PairingCode };

/** Another computer whose W Code this one uses. `id` is that host's. */
export type Machine = {
  id: string;
  label: string;
  kind: "direct" | "ssh" | "wsl";
  /** Its address, SSH destination or WSL distribution. */
  target: string;
  /** Whether an SSH or WSL connection is open. */
  connected: boolean;
};
/** Only the app on this computer sends these. */
export type MachineAction =
  | { type: "list" }
  | { type: "add"; link: string }
  | { type: "ssh"; target: string }
  | { type: "wsl"; distro: string }
  | { type: "open" | "disconnect" | "forget"; id: string };
export type MachineReply = {
  machines: Machine[];
  /** WSL distributions on this computer. */
  distros: string[];
  /** The machine's workbench with its session, when the page has to open it itself. */
  url?: string;
};

/** Where a thread went on. Kept in the thread that stayed, which is read-only from then on. */
export type MovedTo = {
  label: string;
  project: string;
  /** Absent when only the conversation moved. */
  branch?: string;
  /** Changed files that stayed: likely secrets, and repositories inside this one. */
  left?: string[];
};
/** What the machine with the thread tells the other one first. */
export type MoveOffer = {
  /** The checkout's newest commits. Absent for a folder without Git. */
  commits?: string[];
  name: string;
};
/** The project it would join, and the newest of the commits that project has. */
export type MovePlace = { project: string; have?: string };
export type MoveThread = {
  /** The new thread's id. A second request with it changes nothing. */
  id: string;
  project: string;
  thread: Partial<Thread>;
  /** A Git pack in base64, as packCheckout describes it. */
  checkout?: { branch: string; work: string; pack: string };
};
export type MoveReceipt = { project: string; branch?: string };
