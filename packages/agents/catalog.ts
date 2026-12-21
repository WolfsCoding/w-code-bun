import { homedir } from "node:os";
import { join } from "node:path";
import type { Provider } from "./index";

export type Model = { id: string; name: string };

export function catalogEntries(provider: Provider, entries: unknown): Model[] {
  if (!Array.isArray(entries)) return [];
  const found = new Map<string, Model>();
  for (const entry of entries) {
    if (!entry || (provider === "codex" && entry.visibility !== "list")) continue;
    const id = provider === "codex" ? entry.slug : entry.value;
    const name = provider === "codex" ? entry.display_name : entry.displayName;
    if (
      typeof id === "string" &&
      /^[\w][\w.:@/\[\]-]{0,127}$/.test(id) &&
      typeof name === "string" &&
      name.length < 160
    )
      found.set(id, { id, name });
  }
  return [...found.values()];
}

// Read only model metadata. Discovery never sends a user message or opens a turn.
export async function discoverModels(provider: Provider): Promise<Model[]> {
  if (provider === "codex") {
    const cache = Bun.file(
      join(process.env.CODEX_HOME || join(homedir(), ".codex"), "models_cache.json"),
    );
    if (!(await cache.exists()) || cache.size > 16 * 1024 * 1024) return [];
    return catalogEntries(provider, (await cache.json()).models);
  }
  if (provider !== "claude") return [];
  const cli = Bun.which("claude");
  if (!cli || /\.(cmd|bat)$/i.test(cli)) return [];
  const probe = Bun.spawn(
    [
      cli,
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
    ],
    {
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
      return catalogEntries(provider, event.response.response?.models);
  }
  return [];
}
