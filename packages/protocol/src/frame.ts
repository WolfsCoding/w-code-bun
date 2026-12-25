import type { ToolStep } from "@w-code/agents";

/** A page of an agent, kept by the host and shown in a sandboxed frame. */
export type FrameLink = { id: string; title: string; height: number };

/** An app of an MCP server, kept and framed like a page. */
export type AppLink = { id: string; server: string; title: string };
/** What the app has to show: one call of its tool. */
export type AppView = { input: object; result: object; border: boolean };

export const minHeight = 80;
export const maxHeight = 2000;
export const maxTitle = 200;
export const htmlRenderName = "html_render";

/** The page a finished `html_render` call left. Any server can answer with one, so all of it is checked. */
export function frameOf({ name, status, output }: ToolStep): FrameLink | undefined {
  if (status !== "completed" || !output || name.split("__").at(-1) !== htmlRenderName) return;
  let frame: Partial<FrameLink> | undefined;
  try {
    frame = JSON.parse(output)?.frame;
  } catch {
    return;
  }
  const { id, title, height } = frame ?? {};
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/.test(id)) return;
  if (typeof title !== "string" || typeof height !== "number" || !Number.isFinite(height)) return;
  return {
    id,
    title: title.trim().slice(0, maxTitle) || "HTML",
    height: Math.min(maxHeight, Math.max(minHeight, height)),
  };
}

/** The colors and fonts of the workbench under the names T3 Code gives its pages. */
export type FrameTheme = { scheme: "light" | "dark"; variables: Record<string, string> };

// Both kinds of page speak the messages of MCP Apps.
export const sizeChanged = "ui/notifications/size-changed";
export const contextChanged = "ui/notifications/host-context-changed";
export const openLink = "ui/open-link";
export const escaped = "w-code/notifications/escape";
