// The public list of agents that speak ACP, https://agentclientprotocol.com/registry.
// The rules follow T3 Code's AcpRegistrySupport.ts.

export const REGISTRY = "https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json";

/** An agent of the registry as Settings lists it. */
export type RegistryAgent = {
  id: string;
  name: string;
  version: string;
  description: string;
  /** Its website or source. */
  about?: string;
  icon?: string;
  /** Whether an account was made from it. */
  added: boolean;
  /** Whether it is being downloaded. */
  adding: boolean;
};

/** How to get an agent on this computer: one file, an archive with `program` in it, or an npm package. */
export type Download = { args: string[]; env: Record<string, string> } & (
  | { type: "archive"; url: string; format: ArchiveFormat; program: string; sha256?: string }
  | { type: "npm"; name: string; version: string }
);
export type ArchiveFormat = "zip" | "tar" | "file";
export type ListedAgent = Omit<RegistryAgent, "added" | "adding"> & { download: Download };

// W Code runs these itself, with permission modes that hold.
const builtIn = new Set([
  "antigravity-acp",
  "claude-acp",
  "codex-acp",
  "grok-build",
  "kiro",
  "opencode",
  "opencode-v2",
]);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown, limit: number) =>
  typeof value === "string" && value.trim().length > 0 && value.length <= limit
    ? value.trim()
    : undefined;
/** The address when it is a public HTTPS one without a sign-in in it. */
function address(value: unknown) {
  const url = typeof value === "string" && value.length <= 2048 && URL.canParse(value) && new URL(value);
  return url && url.protocol === "https:" && !url.username && !url.password ? url.href : undefined;
}
/** A path that stays in its folder, with forward slashes. */
export function insidePath(value: string) {
  const path = value.trim().replaceAll("\\", "/").replace(/^\.\//, "");
  const parts = path.split("/").filter(Boolean);
  if (!parts.length || path.startsWith("/") || path.includes(":")) return;
  if (parts.some((part) => part === "." || part === "..")) return;
  return parts.join("/");
}
function formatOf(url: string): ArchiveFormat {
  const path = new URL(url).pathname.toLowerCase();
  if (path.endsWith(".zip")) return "zip";
  return /\.(tar\.(gz|bz2)|tgz|tbz2)$/.test(path) ? "tar" : "file";
}
function launchOf({ args = [], env = {} }: Record<string, unknown>) {
  // A .cmd file is started through cmd.exe, which would read other characters as its own.
  if (!Array.isArray(args) || !args.every((arg) => /^[\w@./:=,+-]{1,1024}$/.test(arg))) return;
  if (!isRecord(env)) return;
  const variables = Object.entries(env);
  if (!variables.every(([name, value]) => /^[A-Za-z_]\w*$/.test(name) && typeof value === "string"))
    return;
  return { args: args as string[], env: env as Record<string, string> };
}

const PACKAGE = /^((?:@[a-z0-9~][\w.~-]*\/)?[a-z0-9~][\w.~-]*)@v?(\d+\.\d+\.\d+(?:[-+][\w.+-]+)?)$/i;
function downloadOf(distribution: unknown, target: string): Download | undefined {
  if (!isRecord(distribution)) return;
  const { binary, npx } = distribution;
  // Windows on ARM also runs what was built for x86.
  const names = [target, ...(target === "windows-aarch64" ? ["windows-x86_64"] : [])];
  const found = isRecord(binary) && names.map((name) => binary[name]).find(isRecord);
  if (found) {
    const url = address(found.archive);
    const program = typeof found.cmd === "string" ? insidePath(found.cmd) : undefined;
    const launch = launchOf(found);
    const { sha256 } = found;
    if (!url || !program || !launch) return;
    if (sha256 !== undefined && !(typeof sha256 === "string" && /^[a-f\d]{64}$/i.test(sha256))) return;
    return {
      type: "archive",
      url,
      format: formatOf(url),
      program,
      ...(sha256 !== undefined && { sha256: sha256.toLowerCase() }),
      ...launch,
    };
  }
  if (!isRecord(npx) || typeof npx.package !== "string") return;
  const [, name, version] = PACKAGE.exec(npx.package) ?? [];
  const launch = launchOf(npx);
  return name && launch ? { type: "npm", name, version, ...launch } : undefined;
}

const systems: Partial<Record<NodeJS.Platform, string>> = {
  darwin: "darwin",
  linux: "linux",
  win32: "windows",
};
const processors: Partial<Record<NodeJS.Architecture, string>> = { arm64: "aarch64", x64: "x86_64" };
/** The agents that run on this computer and that W Code does not run itself. An invalid entry is left out. */
export function readRegistry(index: unknown, platform = process.platform, arch = process.arch) {
  if (!isRecord(index) || !Array.isArray(index.agents))
    throw Error("The ACP Registry answered with something else than a list of agents.");
  const target = `${systems[platform]}-${processors[arch]}`;
  return index.agents.filter(isRecord).flatMap((agent): ListedAgent[] => {
    const { id, version, distribution } = agent;
    if (typeof id !== "string" || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(id) || builtIn.has(id)) return [];
    if (typeof version !== "string" || !/^[a-z0-9][\w.+-]{0,63}$/i.test(version)) return [];
    const name = text(agent.name, 50);
    const download = downloadOf(distribution, target);
    if (!name || !download) return [];
    const about = address(agent.website) ?? address(agent.repository);
    const icon = address(agent.icon);
    return [
      {
        ...{ id, name, version, description: text(agent.description, 1024) ?? "" },
        ...(about && { about }),
        ...(icon && { icon }),
        download,
      },
    ];
  });
}

/** The agents that have every word of the search, those with it in their name first. */
export function searchRegistry<Agent extends Pick<RegistryAgent, "id" | "name" | "description">>(
  agents: Agent[],
  query: string,
) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const has = (value: string) => words.every((word) => value.toLowerCase().includes(word));
  const named = agents.filter(({ id, name }) => has(`${id} ${name}`));
  return [
    ...named,
    ...agents.filter(
      (agent) => !named.includes(agent) && has(`${agent.id} ${agent.name} ${agent.description}`),
    ),
  ];
}
