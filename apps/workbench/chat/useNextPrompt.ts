import { useState } from "react";
import type { Thread } from "../../../packages/protocol";
import { callIn } from "../app/api";
import { transcript } from "./mentions";

type Offer = { turn: string; text: string };

/** The predicted next message of each thread, after the turn it answers. In memory only. */
export function useNextPrompt(rootOf: (thread: Thread) => string | undefined) {
  const [offers, set] = useState<Record<string, Offer>>({});
  return {
    /** The one to show, while the reply it follows is still the last thing in the thread. */
    of: ({ id, messages }: Thread) =>
      offers[id] && messages.at(-1)?.turnId === offers[id].turn ? offers[id].text : undefined,
    async predict(thread: Thread) {
      const { id, provider, account, messages, draft, queue, settled, archivedAt } = thread;
      const last = messages.at(-1);
      const root = rootOf(thread);
      // A user who already writes the next message has no use for one.
      if (!root || draft.trim() || queue?.length || settled || archivedAt) return;
      if (last?.role !== "assistant" || !last.turnId) return;
      const turn = last.turnId;
      const text = await callIn(root, "suggestPrompt", {
        thread: id,
        provider,
        account,
        conversation: transcript(thread, 12000),
      });
      if (text) set((old) => ({ ...old, [id]: { turn, text } }));
    },
    dismiss: (id: string) => set(({ [id]: _, ...rest }) => rest),
  };
}
