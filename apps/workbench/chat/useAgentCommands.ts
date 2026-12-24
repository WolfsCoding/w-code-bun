import { useEffect, useState } from "react";
import type { AgentCommand } from "../../../packages/agents";
import type { Thread } from "../../../packages/protocol";
import { useWorkspace } from "../app/workspace";

const lists = new Map<string, AgentCommand[]>();
const asked = new Map<string, number>();

/**
 * The commands and skills of the thread's agent. Undefined while they load for the first time.
 * `wanted` is set while a list that shows them is open, and asks again for what is older.
 */
export function useAgentCommands(
  wanted: boolean,
  { provider, account, access }: Pick<Thread, "provider" | "account" | "access">,
) {
  const ws = useWorkspace();
  const [, answered] = useState(0);
  const key = JSON.stringify([ws.root, provider, access, account]);
  useEffect(() => {
    if (!wanted || Date.now() - (asked.get(key) ?? 0) < 30000) return;
    asked.set(key, Date.now());
    ws.call("agentCommands", provider, access, account)
      .then(
        (commands) => lists.set(key, commands),
        () => {
          asked.delete(key);
          if (!lists.has(key)) lists.set(key, []);
        },
      )
      .then(() => answered((n) => n + 1));
  }, [wanted, key]);
  return lists.get(key);
}
