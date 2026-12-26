import type { BackgroundCommand } from "./provider";
import { CLAUDE_COMMAND_TOOLS } from "./requests";

type Block = {
  type?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
};
type Frame = {
  type?: string;
  subtype?: string;
  parent_tool_use_id?: string | null;
  message?: { id?: string; content?: string | Block[] };
  tool_use_result?: { backgroundTaskId?: string; backgroundOutputPath?: string } | string;
  task_id?: string;
  tool_use_id?: string;
  task_type?: string;
  description?: string;
  status?: string;
  summary?: string;
  tasks?: { task_id: string; task_type?: string; description?: string; start_time?: number }[];
};
type Call = {
  name: string;
  command?: string;
  since: number;
  /** Claude reads nothing until it ends. */
  blocks: boolean;
  /** The message of Claude's own turn it is in. */
  batch?: string;
};

/** Follows the commands Claude has in the background, by the frames of Claude Code 2.1.355. */
export function claudeCommands() {
  const calls = new Map<string, Call>();
  const started = new Map<string, Pick<BackgroundCommand, "step" | "command" | "monitor">>();
  const files = new Map<string, string>();
  let running: BackgroundCommand[] = [];
  let news: string | undefined;

  function blocks(frame: Frame) {
    const { id: message, content } = frame.message ?? {};
    if (!Array.isArray(content)) return;
    const own = !frame.parent_tool_use_id;
    for (const { type, id, name = "", input, tool_use_id } of content) {
      if (type === "tool_use" && id) {
        const agent = name === "Agent" || name === "Task";
        const command = CLAUDE_COMMAND_TOOLS.includes(name);
        if (!own && !agent && !command && name !== "Monitor") continue;
        calls.set(id, {
          name,
          ...(typeof input?.command === "string" ? { command: input.command } : {}),
          since: Date.now(),
          blocks: own && (agent || command) && input?.run_in_background !== true,
          ...(own ? { batch: message } : {}),
        });
      } else if (type === "tool_result" && tool_use_id) calls.delete(tool_use_id);
    }
    const result = frame.tool_use_result;
    if (typeof result === "object" && result?.backgroundTaskId && result.backgroundOutputPath)
      files.set(result.backgroundTaskId, result.backgroundOutputPath);
  }

  return {
    /** Reads a frame. True when `running` changed. */
    read(raw: object) {
      const frame = raw as Frame;
      if (frame.type === "assistant" || frame.type === "user") return (blocks(frame), false);
      if (frame.type !== "system") return false;
      if (frame.subtype === "init") news = undefined;
      if (frame.subtype === "task_started" && frame.task_type === "local_bash" && frame.task_id) {
        const call = calls.get(frame.tool_use_id ?? "");
        const about = {
          ...(frame.tool_use_id ? { step: frame.tool_use_id } : {}),
          ...(call?.command ? { command: call.command } : {}),
          ...(call?.name === "Monitor" ? { monitor: true as const } : {}),
        };
        started.set(frame.task_id, about);
        const at = running.findIndex((item) => item.id === frame.task_id);
        if (at < 0) return false;
        running = running.with(at, { ...running[at], ...about });
        return true;
      }
      // Claude does not wake for a command that somebody stopped.
      if (frame.subtype === "task_notification" && frame.status !== "stopped")
        news = frame.summary || "A background command ended.";
      if (frame.subtype !== "background_tasks_changed") return false;
      const before = running.length;
      running = (frame.tasks ?? [])
        .filter((task) => task.task_type === "local_bash")
        .map(({ task_id: id, description, start_time }) => ({
          id,
          started: start_time ?? Date.now(),
          ...(description ? { description } : {}),
          ...started.get(id),
        }));
      return running.length > 0 || before > 0;
    },
    running: () => running,
    /** What ended since Claude last began a turn. It then begins another one by itself. */
    news: () => news,
    /**
     * The calls of Claude's own turn that hold it up, oldest first. One in the background would let
     * the later calls of its message start, which may need it to be done, so only the last counts.
     */
    blocking() {
      const last = new Map([...calls].map(([id, { batch }]) => [batch ?? id, id]));
      return [...calls].flatMap(([id, { blocks, since, batch }]) =>
        blocks && last.get(batch ?? id) === id ? [{ id, since }] : [],
      );
    },
    /** The last part of what a command wrote. */
    async output(id: string, limit = 16000) {
      const path = files.get(id);
      if (!path || !running.some((command) => command.id === id)) return "";
      const file = Bun.file(path);
      const { size } = file;
      return new TextDecoder().decode(await file.slice(Math.max(0, size - limit)).arrayBuffer());
    },
  };
}
