import type { AgentLink, AgentTurn, Thread } from "@w-code/contracts";
import { samePull } from "@w-code/pulls/model";

/** The thread with the message an agent sent it and room for the answer. */
export function withTurn(
  thread: Thread,
  { id, userText, started, from, fromThread }: AgentTurn,
): Thread {
  const user = thread.messages.find((message) => message.turnId === id && message.role === "user");
  if (user?.from) return thread;
  if (user)
    return {
      ...thread,
      messages: thread.messages.map((message) =>
        message === user ? { ...message, from, fromThread } : message,
      ),
    };
  return {
    ...thread,
    settled: false,
    snoozedUntil: undefined,
    updated: started,
    messages: [
      ...thread.messages,
      { role: "user", turnId: id, text: userText, from, fromThread, createdAt: started },
      { role: "assistant", turnId: id, text: "", createdAt: started },
    ],
  };
}
export function withLink(thread: Thread, link: AgentLink): Thread {
  if (thread.id !== link.thread) return thread;
  const linked = "pull" in link ? thread.pullRequests : thread.issues;
  if (linked?.some((item) => samePull(item, "pull" in link ? link.pull : link.issue))) return thread;
  return "pull" in link
    ? { ...thread, pullRequests: [...(thread.pullRequests ?? []), link.pull] }
    : { ...thread, issues: [...(thread.issues ?? []), link.issue] };
}
