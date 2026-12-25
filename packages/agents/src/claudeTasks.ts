import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { tasksOf, type AgentTask } from "./activity";

/** Claude's own list of what is left to do. Newer models get these tools only when asked for. */
export const TASK_TOOLS = ["TaskCreate", "TaskUpdate", "TaskList", "TaskGet"];

/**
 * The task list of a session. A tool call tells of one task at a time, and a resumed session of
 * none, so the list is read where Claude Code keeps it. That is no public interface of it.
 */
export function savedTasks(home = join(homedir(), ".claude"), session: string): AgentTask[] {
  const folder = join(home, "tasks", session);
  try {
    const saved = readdirSync(folder)
      .filter((name) => /^\d+\.json$/.test(name))
      .sort((a, b) => parseInt(a) - parseInt(b))
      .map((name) => JSON.parse(readFileSync(join(folder, name), "utf8")))
      .filter(({ metadata }) => !metadata?._internal);
    return tasksOf(saved.map(({ subject, status }) => ({ text: subject, status })));
  } catch {
    return [];
  }
}
