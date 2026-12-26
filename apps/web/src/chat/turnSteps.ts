import { useEffect, useMemo, useState } from "react";
import type { ToolStep } from "@w-code/agents";
import type { Message, Thread } from "@w-code/contracts";
import { turnsApart, withSteps } from "@w-code/contracts/transcript";
import { call } from "../app/api";
import { initialCount } from "./readingPlace";

type Loaded = {
  /** By turn. A turn whose tool calls are gone has none. */
  steps: Map<string, ToolStep[] | undefined>;
  /** Each message with its tool calls. The same one every time, so that its row is not drawn again. */
  whole: WeakMap<Message, Message>;
  ready?: boolean;
};
const MAX_THREADS = 8;
/** The threads that were open last, the latest at the end. */
const opened = new Map<string, Loaded>();
function open(thread: string) {
  const loaded: Loaded = opened.get(thread) ?? { steps: new Map(), whole: new WeakMap() };
  opened.delete(thread);
  opened.set(thread, loaded);
  if (opened.size > MAX_THREADS) opened.delete(opened.keys().next().value!);
  return loaded;
}

/** The messages with the tool calls the host keeps apart. */
export async function wholeMessages(messages: Message[]) {
  const turns = turnsApart(messages);
  if (!turns.length) return messages;
  const steps = await call("turnSteps", turns);
  return messages.map((message) => withSteps(message, (turn) => steps[turn]));
}

/** Load the opening page first. Older calls can arrive after the timeline is visible. */
export function useWholeThread(thread: Thread): Thread | undefined {
  const loaded = useMemo(() => open(thread.id), [thread.id]);
  const [version, update] = useState(0);
  const { messages } = thread;
  const turns = useMemo(() => turnsApart(messages), [messages]);
  const missing = useMemo(() => {
    const absent = (turn: string) => !loaded.steps.has(turn);
    if (!loaded.ready) {
      const count = initialCount(thread.id, messages.length);
      const visible = turnsApart(messages.slice(-count)).filter(absent);
      if (visible.length) return visible;
      loaded.ready = true;
    }
    return turns.filter(absent);
  }, [loaded, turns, version]);
  const key = JSON.stringify(missing);
  useEffect(() => {
    if (!missing.length) return;
    let shown = true;
    void call("turnSteps", missing)
      .catch((): Record<string, ToolStep[]> => {
        // This view goes on without them. The next one asks again.
        opened.delete(thread.id);
        return {};
      })
      .then((found) => {
        for (const turn of missing) loaded.steps.set(turn, found[turn]);
        if (shown) update((n) => n + 1);
      });
    return () => {
      shown = false;
    };
  }, [loaded, key]);
  const whole = useMemo(() => {
    if (!loaded.ready) return;
    if (!turns.length) return messages;
    return messages.map((message) => {
      if (!message.stepCount || message.steps) return message;
      const known = loaded.whole.get(message);
      if (known) return known;
      const whole = withSteps(message, (turn) => loaded.steps.get(turn));
      if (whole !== message) loaded.whole.set(message, whole);
      return whole;
    });
  }, [loaded, messages, turns, version]);
  if (whole) return whole === messages ? thread : { ...thread, messages: whole };
}
