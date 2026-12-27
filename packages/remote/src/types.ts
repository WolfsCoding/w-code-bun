import type { Access } from "@w-code/agents/access";
import type { LocalServer } from "@w-code/browser/types";
import type { Message, Thread } from "@w-code/contracts";

/** Tailscale listens on the tailnet address, and lan on every private one. */
export type NetworkMode = "off" | "tailnet" | "lan";
export type ClientScope = keyof typeof clientPermissions;
export const clientPermissions = {
  threads: ["View threads", "Read projects, conversations and live agent output."],
  operate: [
    "Operate threads",
    "Start agents, send messages and approve tools. Agents can run commands and change files.",
  ],
  files: ["Read files", "Browse, search and read workspace files and changes."],
  edit: ["Write files", "Edit, create, move and delete files."],
  git: ["Manage source control", "Change branches, worktrees, issues and pull requests."],
  diagnostics: ["View diagnostics", "Read usage, logs and system information."],
  terminal: ["Operate terminals", "Run commands with the server account’s permissions."],
  preview: ["Operate previews", "Use the built-in browser and connect to shared local ports."],
  settings: [
    "Manage settings",
    "Change providers, projects, tools and scheduled tasks. These can run commands.",
  ],
  viewAccess: ["View access", "See authorized clients and pairing links."],
  manageAccess: [
    "Manage access",
    "Create pairing links, revoke clients and change preview and activity sharing.",
  ],
} as const;
export const standardScopes = Object.keys(clientPermissions) as ClientScope[];
export const readScopes: ClientScope[] = ["threads", "files", "diagnostics"];
export type PairingLink = {
  id: string;
  label?: string;
  created: number;
  expires: number;
  scopes?: ClientScope[];
};
/** Someone paired with this host. `machine` is W Code on another computer. */
export type Device = {
  /** Older links grant workbench access, without access administration. */
  scopes?: ClientScope[];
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
export type PairingCode = PairingLink & {
  code: string;
  /** Where the code can be used, best address first. */
  links: { url: string; kind: Endpoint["kind"] | "relay"; qr: string }[];
};
/** What alerts on phones say: nothing, that something happened, or in which thread too. */
export type AlertMode = "off" | "private" | "named";
export type RelayState = {
  url: string;
  state: "connecting" | "online" | "failed";
  /** Whether it serves the page guests need. A relay from before that does not. */
  guests?: true;
  error?: string;
};
export type AccessSnapshot = {
  pairingLinks?: PairingLink[];
  requireApproval?: boolean;
  requests?: (Device & { confirmation: string; linkId: string })[];
  defaultEndpoint?: string;
  httpsPort?: number;
  holdWebhooks?: boolean;
  current?: string;
  scopes?: ClientScope[];
  label: string;
  network: NetworkMode;
  port: number;
  endpoints: Endpoint[];
  tailscale: TailscaleStatus;
  tailscaleServe: boolean;
  relay?: RelayState;
  relayPublicKey?: string;
  alerts: AlertMode;
  /** Whether paired devices may use the built-in browser and reach local ports. */
  devServers: boolean;
  devices: (Device & { online: boolean })[];
  /** Why the gateway is not reachable the way it was asked to be. */
  problem?: string;
};
/** Paired clients may request a scoped subset via the sharing RPC. */
export type AccessAction =
  | { type: "snapshot" }
  | { type: "network"; mode: NetworkMode; port?: number }
  | { type: "tailscaleServe"; on: boolean; port?: number }
  | { type: "defaultEndpoint"; url: string }
  | { type: "rename"; label: string }
  | { type: "relay"; url: string; key: string }
  | { type: "relayOff" }
  | { type: "holdWebhooks"; on: boolean }
  | { type: "alerts"; mode: AlertMode }
  | { type: "devServers"; on: boolean }
  | { type: "code"; label?: string; scopes?: ClientScope[] }
  | { type: "revokeLink"; id: string }
  | { type: "approval"; on: boolean }
  | { type: "approve" | "deny"; id: string }
  | { type: "revoke"; id: string }
  | { type: "revokeAll" };
export type AccessReply = AccessSnapshot & { code?: PairingCode };

export type Route = { kind: "direct" | "ssh" | "wsl" | "relay"; target: string };
export type MachinePreferences = {
  icon?: "desktop" | "laptop" | "server" | "cloud";
  alias?: string;
  pinned?: boolean;
  disabled?: boolean;
  weight?: 0 | 25 | 50 | 100;
  pulls?: "off" | "read" | "read-write";
  link?: "off" | "read" | "write" | "full";
};
/** An existing pairing on a machine whose owner granted administration to this device. */
export type Peer = { id:string; label:string; access:NonNullable<MachinePreferences["link"]>; connected:boolean };
export type LinkedRequest = {
  action: "projects"|"list"|"read"|"start"|"send";
  access:"read"|"write"|"full";
  project?:string;
  thread?:string;
  message?:string;
};
export type SharedProject = { id: string; root: string; capacity: number };
/** Another computer whose W Code this one uses. `id` is that host's. */
export type Machine = MachinePreferences & {
  routes?: Route[];
  activeRoute?: Route;
  scopes?: ClientScope[];
  problem?: string;
  checking?: boolean;
  id: string;
  label: string;
  kind: "direct" | "ssh" | "wsl" | "relay";
  /** Its address, SSH destination, WSL distribution, or `<relay>#<its key>`. */
  target: string;
  /** Whether the last direct check succeeded or a tunnel is open. */
  connected: boolean;
};
/** A port of another machine that this computer has at `localhost` too. */
export type Forward = { machine: string; port: number; local: number };
/** Only the app on this computer sends these. */
export type MachineAction =
  | { type: "list" }
  | { type: "add"; link: string; expected?: string; access?: MachinePreferences["link"] }
  | { type: "ssh"; target: string; expected?: string }
  | { type: "settings"; id: string; patch: MachinePreferences }
  | { type: "balance"; enabled: boolean }
  | { type: "route"; id: string; route: Route; to: number | null }
  | { type: "check"; id: string }
  | { type: "draft"; id: string; project: string }
  | { type: "hosts" }
  | { type: "wsl"; distro: string }
  | { type: "open" | "disconnect" | "forget"; id: string }
  /** Lists its dev servers. `shareServers` turns them on there, over SSH or WSL. */
  | { type: "servers" | "shareServers"; id: string }
  | { type: "forward" | "stopForward"; id: string; port: number };
export type MachineReply = {
  localId?:string;
  localLabel?:string;
  machines: Machine[];
  local?: MachinePreferences;
  balance?: boolean;
  hosts?: string[];
  /** WSL distributions on this computer. */
  distros: string[];
  forwards: Forward[];
  /** The dev servers of the machine that was asked. None at all when it does not share them. */
  servers?: LocalServer[] | null;
  /** The machine's workbench with its session, when the page has to open it itself. */
  url?: string;
};

/** A file a guest sent along. It waits on the host until the owner takes or dismisses it. */
export type GuestFile = { id: string; name: string; size: number };
/** A link that shows one thread to one browser. */
export type GuestLink = {
  id: string;
  thread: string;
  title: string;
  created: number;
  expires: number;
  /** Whether someone opened it. It works in no other browser from then on. */
  joined: boolean;
  /** Whether the guest may propose messages. */
  messages: boolean;
  /** Whether files may come along with them. */
  files: boolean;
  /** Messages that wait for the owner. None runs by itself. */
  proposed: { id: string; text: string; at: number; files?: GuestFile[] }[];
};
export type GuestAction =
  | { type: "list" }
  | { type: "share"; thread: string; hours: number; messages: boolean; files?: boolean }
  | { type: "stop"; id: string }
  /** Takes a proposed message off the list, used or not. */
  | { type: "answer"; id: string; message: string };
export type GuestReply = {
  links: GuestLink[];
  /** The new link, for each address of this computer. Shown once. */
  urls?: { url: string; kind: Endpoint["kind"] | "relay" }[];
};
/** An agent outside W Code, such as Claude Code in a terminal, that signed in over MCP. */
export type OutsideAgent = {
  id: string;
  /** What the agent calls itself. */
  name: string;
  /** The most a thread it starts or writes to may do. */
  access: Access | "read-only";
  created: number;
  seen: number;
  expires: number;
};
/** Only the app on this computer sends these. */
export type OutsideAction =
  | { type: "list" }
  | { type: "turn"; on: boolean }
  | { type: "allow"; id: string; access: OutsideAgent["access"] }
  | { type: "deny" | "revoke"; id: string };
export type OutsideReply = {
  /** The MCP address. Absent while no agent may connect. */
  url?: string;
  agents: OutsideAgent[];
  /** Sign-ins that wait for the user. The page in the browser shows the same `code`. */
  requests: { id: string; name: string; code: string }[];
};
/** All a guest gets of a thread. */
export type GuestThread = {
  version: string;
  title: string;
  running: boolean;
  expires: number;
  mayAsk: boolean;
  mayAttach: boolean;
  /** The guest's own messages that wait, with the names of their files. */
  asked: { text: string; files: string[] }[];
  messages: {
    role: Message["role"];
    /** Empty for an error, which can name files and accounts. */
    text: string;
    progress?: { text: string; steer?: true }[];
    /** How many tools the agent used. Not which, and not what they returned. */
    steps?: number;
  }[];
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
