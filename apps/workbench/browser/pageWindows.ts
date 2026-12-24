import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { Preferences } from "../../../packages/preferences";
import type { Attachment } from "../../../packages/protocol";
import type { Look } from "../../../packages/themes";
import { call } from "../app/api";

/** What the browser of a thread needs in a window of its own. The pages come from the host. */
export type WindowView = { preferences: Preferences; look: Look; desktop: boolean };
export type ToWindow =
  { to: "windows"; type: "hello" } | { to: "windows"; type: "view"; view: WindowView };
export type FromWindow = { to: "main"; thread: string } & (
  { type: "ready" } | { type: "back" } | { type: "attach"; attachment: Attachment }
);
export const windowChannel = "wcb-browser-windows";
/** Held by a window for as long as it is open, however it ends. */
export const windowLock = (thread: string) => "wcb-browser-window-" + thread;
/** What the host calls the window. The thread itself can have one too. */
export const windowName = (thread: string) => "browser:" + thread;

/** The threads whose browser is in a window of its own, seen from the main window. */
export function usePageWindows(
  { preferences, look, desktop }: WindowView,
  {
    attach,
    back,
  }: { attach: (thread: string, added: Attachment) => void; back: (thread: string) => void },
) {
  const [open, setOpen] = useState<string[]>([]);
  const channel = useRef<BroadcastChannel>(null);
  const tell = useEffectEvent(() =>
    channel.current!.postMessage({
      to: "windows",
      type: "view",
      view: { preferences, look, desktop },
    } satisfies ToWindow),
  );
  const heard = useEffectEvent((message: FromWindow) => {
    const { thread } = message;
    if (message.type === "attach") return attach(thread, message.attachment);
    if (message.type === "back") return back(thread);
    tell();
    if (open.includes(thread)) return;
    setOpen((old) => [...old, thread]);
    void navigator.locks.request(windowLock(thread), () =>
      setOpen((old) => old.filter((item) => item !== thread)),
    );
  });
  useEffect(() => {
    const port = new BroadcastChannel(windowChannel);
    channel.current = port;
    port.onmessage = ({ data }: MessageEvent<ToWindow | FromWindow>) =>
      data.to === "main" && heard(data);
    port.postMessage({ to: "windows", type: "hello" } satisfies ToWindow);
    return () => port.close();
  }, []);
  useEffect(() => tell(), [preferences, look]);
  return {
    has: (thread: string) => open.includes(thread),
    /** Opens the window of a thread, or raises the one it has. */
    show: (thread: string) => call("popOut", thread, "browser"),
  };
}
