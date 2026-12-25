import { homedir } from "node:os";
import { join } from "node:path";
import type { AgentOption } from "./agentOptions";
import { commandLine, envOf, type Launch } from "./launch";
import { SPEED, STANDARD, windowsOf, type Speed } from "./modelOptions";
import type { Provider } from "./providers";

export type EffortLevel = { id: string; description?: string };
export type Model = {
  id: string;
  name: string;
  /** The reasoning levels the CLI reports for the model, lowest first. */
  efforts?: EffortLevel[];
  /** The level the CLI runs the model at when none is passed. */
  effort?: string;
  /** The speeds above the normal one that the model has for this account. */
  speeds?: Speed[];
  /** The speed the CLI is set to when none is passed, where it is not the normal one. */
  speed?: string;
  /** Claude can plan the work as workflows of many agents. */
  ultracode?: boolean;
  /** An older model, listed after the current ones. */
  legacy?: boolean;
  /** What else an ACP agent lets the user set. */
  options?: AgentOption[];
  /** Added by the user. The CLI does not list it. */
  custom?: boolean;
  /** Hidden by the user. No picker lists it. */
  hidden?: boolean;
};

export const EFFORT = /^[a-z]{1,16}$/;
const FAST: Speed = {
  id: "fast",
  name: "Fast",
  description: "Faster answers from the same model, at a higher price",
};

function effortLevels(levels: unknown): EffortLevel[] | undefined {
  if (!Array.isArray(levels)) return;
  return levels.flatMap((level): EffortLevel[] => {
    const id = typeof level === "string" ? level : level?.effort;
    if (typeof id !== "string" || !EFFORT.test(id)) return [];
    const description = level?.description;
    return [typeof description === "string" && description.length < 200 ? { id, description } : { id }];
  });
}

/** The service tiers of a Codex model. Older CLIs only name them. */
function speedTiers({ service_tiers, additional_speed_tiers }: Record<string, unknown>): Speed[] {
  const tiers =
    Array.isArray(service_tiers) && service_tiers.length ? service_tiers : additional_speed_tiers;
  if (!Array.isArray(tiers)) return [];
  return tiers.flatMap((tier): Speed[] => {
    const id = typeof tier === "string" ? tier : tier?.id;
    if (typeof id !== "string" || !SPEED.test(id) || id === STANDARD) return [];
    const { name, description } = typeof tier === "string" ? ({} as Record<string, unknown>) : tier;
    return [
      {
        id,
        name:
          typeof name === "string" && name && name.length < 40
            ? name
            : id[0].toUpperCase() + id.slice(1),
        ...(typeof description === "string" &&
          description &&
          description.length < 200 && { description }),
      },
    ];
  });
}

type Account = {
  /** Claude has Fast mode for the account. */
  fast?: boolean;
  /** Claude has workflows for the account. */
  ultracode?: boolean;
  /** The service tier in the settings of Codex. */
  tier?: unknown;
};
export function catalogEntries(provider: Provider, entries: unknown, account: Account = {}): Model[] {
  if (!Array.isArray(entries)) return [];
  const found = new Map<string, Model>();
  for (const entry of entries) {
    if (!entry || (provider === "codex" && entry.visibility !== "list")) continue;
    // Claude lists its default model first under the alias "default", then again by name.
    const alias = provider === "claude" && entry.value === "default";
    const id = provider === "codex" ? entry.slug : (entry.resolvedModel ?? entry.value);
    const name =
      provider === "codex"
        ? entry.display_name
        : alias
          ? typeof entry.description === "string" && entry.description.split(" · ")[0]
          : entry.displayName;
    if (
      typeof id !== "string" ||
      !/^[\w][\w.:@/\[\]-]{0,127}$/.test(id) ||
      typeof name !== "string" ||
      !name ||
      name.length >= 160 ||
      (alias && (!entry.resolvedModel || found.has(id))) ||
      // One entry stands for both windows of a model.
      windowsOf(id).some((window) => window.id !== id && found.has(window.id))
    )
      continue;
    const efforts = effortLevels(
      provider === "codex" ? entry.supported_reasoning_levels : entry.supportedEffortLevels,
    );
    const effort = provider === "codex" && entry.default_reasoning_level;
    const speeds =
      provider === "codex"
        ? speedTiers(entry)
        : account.fast && entry.supportsFastMode === true
          ? [FAST]
          : [];
    // Codex takes "fast" for the tier that it lists as "priority".
    const tier = [account.tier, account.tier === "fast" && "priority", entry.default_service_tier].find(
      (tier) => speeds.some(({ id }) => id === tier),
    );
    // Setting a known ID again keeps its place, so the default model stays first.
    found.set(id, {
      id,
      name: windowsOf(id).length ? name.replace(/ \([^)]*\b1M\b[^)]*\)$/, "") : name,
      ...(efforts && { efforts }),
      ...(typeof effort === "string" && EFFORT.test(effort) && { effort }),
      ...(speeds.length && { speeds }),
      ...(tier && { speed: tier }),
      ...(account.ultracode && efforts?.some(({ id }) => id === "xhigh") && { ultracode: true }),
      ...(entry.overflow === true && { legacy: true }),
    });
  }
  return [...found.values()];
}

// Discovery reads model metadata only. It never sends a user message or opens a turn.
export async function codexModels(launch: Launch): Promise<Model[]> {
  const home = envOf(launch).CODEX_HOME || join(homedir(), ".codex");
  const cache = Bun.file(join(home, "models_cache.json"));
  if (!(await cache.exists()) || cache.size > 16 * 1024 * 1024) return [];
  const settings = await Bun.file(join(home, "config.toml"))
    .text()
    .then((text) => Bun.TOML.parse(text) as { service_tier?: unknown })
    .catch(() => undefined);
  return catalogEntries("codex", (await cache.json()).models, { tier: settings?.service_tier });
}

const controlLine = (request_id: string, request: object) =>
  JSON.stringify({ type: "control_request", request_id, request }) + "\n";

export async function claudeModels(launch: Launch): Promise<Model[]> {
  const probe = Bun.spawn(
    commandLine({ command: launch.command }, [
      "-p",
      "--verbose",
      "--restricted",
      "--strict-mcp-config",
      "--disable-slash-commands",
      "--tools",
      "Read",
      "--permission-mode",
      "dontAsk",
      "--output-format",
      "stream-json",
      "--input-format",
      "stream-json",
    ]),
    {
      env: envOf(launch),
      // Claude only says whether the account has Fast mode once it is asked for.
      stdin: new TextEncoder().encode(
        controlLine("fast", { subtype: "apply_flag_settings", settings: { fastMode: true } }) +
          controlLine("models", { subtype: "initialize" }) +
          controlLine("settings", { subtype: "get_settings" }),
      ),
      stdout: "pipe",
      stderr: "ignore",
      timeout: 5000,
      maxBuffer: 2 * 1024 * 1024,
    },
  );
  const text = await new Response(probe.stdout).text();
  if ((await probe.exited) !== 0) return [];
  type Answer = {
    models?: unknown;
    fast_mode_state?: string;
    fast_mode_disabled_reason?: string;
    applied?: { ultracodeAvailable?: boolean };
  };
  const answers: Record<string, Answer | undefined> = {};
  for (const line of text.split("\n")) {
    if (!line.startsWith("{")) continue;
    const { type, response } = JSON.parse(line);
    if (type === "control_response") answers[response?.request_id] = response?.response;
  }
  const { models, fast_mode_state, fast_mode_disabled_reason } = answers.models ?? {};
  return catalogEntries("claude", models, {
    fast: !!fast_mode_state && !fast_mode_disabled_reason,
    ultracode: answers.settings?.applied?.ultracodeAvailable === true,
  });
}
