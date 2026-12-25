import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { call } from "../app/api";
import { readAlerts } from "../settings/notifications";
import {
  changesOf,
  popoutChannel,
  popoutLock,
  type PopoutActions,
  type PopoutView,
  type ToMain,
  type ToPopout,
} from "./popouts";

/**
 * The threads shown in windows of their own. Two windows that each keep the state would save over
 * each other, so those windows only mirror this one: it sends them what changes and does what
 * they ask.
 */
export function usePopouts(
  view: (id: string) => PopoutView | undefined,
  actions: (id: string) => PopoutActions,
) {
  const [open, setOpen] = useState<string[]>([]);
  const shown = useRef(new Map<string, PopoutView>());
  const focused = useRef<string>(undefined);
  const channel = useRef<BroadcastChannel>(null);
  const latest = useRef(actions);
  latest.current = actions;
  function read(id: string) {
    if (focused.current === id && shown.current.get(id)?.thread.unread)
      latest.current(id).patch({ unread: false });
  }
  useEffect(() => {
    const port = new BroadcastChannel(popoutChannel);
    channel.current = port;
    const watched = new Set<string>();
    function ready(id: string) {
      shown.current.delete(id);
      setOpen((old) => [...old.filter((item) => item !== id), id]);
      if (watched.has(id)) return;
      watched.add(id);
      // Granted once that window is gone, however it went.
      void navigator.locks.request(popoutLock(id), () => {
        watched.delete(id);
        shown.current.delete(id);
        if (focused.current === id) focused.current = undefined;
        setOpen((old) => old.filter((item) => item !== id));
      });
    }
    port.onmessage = ({ data }: MessageEvent<ToMain | ToPopout>) => {
      if (data.to !== "main") return;
      const { id } = data;
      if (data.type === "ready") ready(id);
      else if (data.type === "focus") {
        if (data.focused) focused.current = id;
        else if (focused.current === id) focused.current = undefined;
        read(id);
        if (data.focused) readAlerts(id);
      } else {
        // The window already shows its own edit. Sending it back would undo what was typed since.
        const view = shown.current.get(id);
        if (view && data.name === "patch")
          shown.current.set(id, { ...view, thread: { ...view.thread, ...data.args[0] } });
        // The next message has to find what this one changed.
        const act: (...args: never[]) => void = latest.current(id)[data.name];
        flushSync(() => act(...(data.args as never[])));
      }
    };
    port.postMessage({ to: "popouts", type: "hello" } satisfies ToPopout);
    return () => port.close();
  }, []);
  useEffect(() => {
    for (const id of open) {
      const next = view(id);
      if (!next) {
        void call("popIn", id);
        continue;
      }
      const change = changesOf(shown.current.get(id), next);
      shown.current.set(id, next);
      if (change) channel.current!.postMessage({ to: "popout", id, change } satisfies ToPopout);
      read(id);
    }
  });
  return {
    has: (id: string) => open.includes(id),
    /** Whether the user is looking at the thread in its own window. */
    focused: (id: string) => focused.current === id,
  };
}
