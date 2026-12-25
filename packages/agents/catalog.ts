import { homedir } from "node:os";
import { join } from "node:path";
import type { AgentOption } from "./agentOptions";
import { commandLine, envOf, type Launch } from "./launch";
import type { Provider } from "./providers";

export type EffortLevel = { id: string; description?: string };
export type Model = {
  id: string;
  name: string;
  /** The reasoning levels the CLI reports for the model, lowest first. */
  efforts?: EffortLevel[];
  /** The level the CLI runs the model at when none is passed. */
  effort?: string;
  /** An older model, listed after the current ones. */
  legacy?: boolean;
  /** What else an ACP agent lets the user set. */
  options?: AgentOption[];
};

export const EFFORT = /^[a-z]{1,16}$/;

function effortLevels(levels: unknown): EffortLevel[] | undefined {
  if (!Array.isArray(levels)) return;
  return levels.flatMap((level): EffortLevel[] => {
    const id = typeof level === "string" ? level : level?.effort;
    if (typeof id !== "string" || !EFFORT.test(id)) return [];
    const description = level?.description;
    return [typeof description === "string" && description.length < 200 ? { id, description } : { id }];
  });
}

export function catalogEntries(provider: Provider, entries: unknown): Model[] {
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
      (alias && (!entry.resolvedModel || found.has(id)))
    )
      continue;
    const efforts = effortLevels(
      provider === "codex" ? entry.supported_reasoning_levels : entry.supportedEffortLevels,
    );
    const effort = provider === "codex" && entry.default_reasoning_level;
    // Setting a known ID again keeps its place, so the default model stays first.
    found.set(id, {
      id,
      name,
      ...(efforts && { efforts }),
      ...(typeof effort === "string" && EFFORT.test(effort) && { effort }),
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
  return catalogEntries("codex", (await cache.json()).models);
}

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
      stdin: new TextEncoder().encode(
        JSON.stringify({
          type: "control_request",
          request_id: "models",
          request: { subtype: "initialize" },
        }) + "\n",
      ),
      stdout: "pipe",
      stderr: "ignore",
      timeout: 5000,
      maxBuffer: 2 * 1024 * 1024,
    },
  );
  const text = await new Response(probe.stdout).text();
  if ((await probe.exited) !== 0) return [];
  for (const line of text.split("\n")) {
    if (!line.startsWith("{")) continue;
    const event = JSON.parse(line);
    if (event.type === "control_response" && event.response?.request_id === "models")
      return catalogEntries("claude", event.response.response?.models);
  }
  return [];
}
