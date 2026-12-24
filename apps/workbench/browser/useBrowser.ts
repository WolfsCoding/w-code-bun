import { useEffect, useEffectEvent, useState } from "react";
import { call } from "../app/api";
import type { Attachment } from "../../../packages/protocol";
import { isLoopback, pickPrompt, webAddress } from "../../../packages/browser/types";
import { browser, useBrowserState } from "./client";

/**
 * Which threads show their browser, and where links of the workbench open. The pages live in the
 * host, so a hidden browser keeps them.
 */
export function useBrowser({
  enabled,
  desktop,
  thread,
  linkTarget,
  reveal,
  picked,
  report,
}: {
  enabled: boolean;
  desktop: boolean;
  /** The selected thread, or "". */
  thread: string;
  linkTarget: "system" | "app";
  /** Uncovers the middle of the window. */
  reveal: () => void;
  /** Adds a picked element to the message being written in a thread. */
  picked: (thread: string, attachment: Attachment) => void;
  report: (error: unknown) => void;
}) {
  const [shown, setShown] = useState<Record<string, boolean>>({});
  useBrowserState(enabled);
  const show = (on: boolean, id = thread) =>
    setShown((old) => (!!old[id] === on ? old : { ...old, [id]: on }));
  function open(url: string) {
    browser.send({ type: "new", thread, url });
    show(true);
    reveal();
  }
  const listen = useEffectEvent((event: MouseEvent) => {
    if (event.defaultPrevented || (event.button !== 0 && event.button !== 1)) return;
    const link = event.target instanceof Element && event.target.closest("a[target=_blank]");
    const url = link && webAddress((link as HTMLAnchorElement).href);
    if (!url) return;
    // As in T3 Code, a modified click opens the link in the other place.
    const other = event.ctrlKey || event.metaKey || event.button === 1;
    // On a paired device `localhost` in a reply means the host, which only this browser reaches.
    const there = browser.read().device && isLoopback(new URL(url).hostname);
    const here = enabled && !!thread && (there || (linkTarget === "app") !== other);
    if (here) open(url);
    // The native window swallows new windows, so its host opens the system's browser.
    else if (desktop) void call("openLink", url).catch(report);
    else return;
    event.preventDefault();
  });
  useEffect(() => {
    const click = (event: MouseEvent) => listen(event);
    // Electrobun takes a Ctrl-click on a link before any listener here. The release is still ours.
    const release = (event: MouseEvent) => {
      if (desktop && event.button === 0 && event.ctrlKey) listen(event);
    };
    document.addEventListener("pointerup", release);
    document.addEventListener("click", click);
    document.addEventListener("auxclick", click);
    return () => {
      document.removeEventListener("pointerup", release);
      document.removeEventListener("click", click);
      document.removeEventListener("auxclick", click);
    };
  }, [desktop]);
  const shows = useEffectEvent((id: string) => {
    show(true, id);
    if (id !== thread && browser.read().threads[id]?.ask)
      report("An agent in another thread waits for your answer in its browser.");
  });
  const attach = useEffectEvent(picked);
  const failed = useEffectEvent(report);
  useEffect(
    () =>
      browser.listen((event) => {
        if (event.type === "show") shows(event.thread);
        if (event.type === "picked") {
          const { tag, text, image } = event.pick;
          const name = [tag, text.replace(/\s+/g, " ").slice(0, 40).trim()].filter(Boolean).join(" · ");
          attach(event.thread, { name, text: pickPrompt(event.pick), image });
        }
        if (event.type === "error") failed(Error(event.message));
      }),
    [],
  );
  return { enabled, shown: enabled && !!thread && !!shown[thread], show, open, attach: picked };
}
