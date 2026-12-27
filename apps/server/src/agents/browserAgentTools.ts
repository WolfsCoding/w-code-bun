import type { BrowserService } from "@w-code/browser";
import { browserTools } from "@w-code/browser/tools";
import type { AgentTool } from "./agentServer";

/**
 * The browser's tools for the MCP server of a run. The browser asks in its own panel where the
 * thread's mode wants it, so no call needs a card in the thread.
 */
export const browserAgentTools = (browser: BrowserService, enabled: (project?: string) => boolean) =>
  browserTools(browser).map(({ name, description, inputSchema, annotations, call }): AgentTool => ({
    name,
    offered: ({ project }) => enabled(project),
    description,
    fields: inputSchema.properties,
    required: inputSchema.required,
    effect: annotations.readOnlyHint ? "read" : () => "read",
    run: (args, { thread, access }, signal) => call({ thread, access, signal }, args),
  }));
