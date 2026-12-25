import { useEffect, useEffectEvent, useState } from "react";
import { call } from "../app/api";
import type { Attachment } from "../../../packages/protocol";
import { isLoopback, webAddress } from "../../../packages/browser/types";
import { browser, useBrowserState } from "./client";
import { usePageWindows, type WindowView } from "./pageWindows";

type Place = "panel" | "float";
/**
 * Where threads show their browser, and where links of the workbench open. The pages live in the
 * host, so a hidden browser keeps them.
 */
export function useBrowser({
  enabled,
  windowed,
  view,
  thread,
  linkTarget,
  reveal,
  picked,
  report,
}: {
  enabled: boolean;
  /** Whether a browser can have a window of its own. */
  windowed: boolean;
  view: WindowView;
  /** The selected thread, or "". */
  thread: string;
  linkTarget: "system" | "app";
  /** Uncovers the middle of the window. */
  reveal: () => void;
  /** Adds what was marked on a page to the message being written in a thread. */
  picked: (thread: string, attachment: Attachment) => void;
  report: (error: unknown) => void;
}) {
  const { desktop } = view;
  const [places, setPlaces] = useState<Record<string, Place | undefined>>({});
  useBrowserState(enabled);
  const put = (id: string, place?: Place) =>
    setPlaces((old) => (old[id] === place ? old : { ...old, [id]: place }));
  const windows = usePageWindows(view, { attach: picked, back: (id) => put(id, "panel") });
  function show(on: boolean, id = thread) {
    if (on && windows.has(id)) void windows.show(id).catch(report);
    // What covers the panel leaves a floating page alone.
    else if (on || places[id] === "panel") put(id, on ? "panel" : undefined);
  }
  function popOut() {
    put(thread);
    void windows.show(thread).catch(report);
  }
  function open(url: string, id = thread) {
    browser.send({ type: "new", thread: id, url });
    show(true, id);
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
    const asks = !!browser.read().threads[id]?.ask;
    // A page that is in sight stays where it is, unless there is something to answer.
    if (asks || (!windows.has(id) && places[id] !== "float")) show(true, id);
    if (id !== thread && asks)
      report("An agent in another thread waits for your answer in its browser.");
  });
  const failed = useEffectEvent(report);
  useEffect(
    () =>
      browser.listen((event) => {
        if (event.type === "show") shows(event.thread);
        if (event.type === "error") failed(Error(event.message));
      }),
    [],
  );
  const place = enabled && thread ? places[thread] : undefined;
  return {
    enabled,
    shown: place === "panel",
    floating: place === "float",
    show,
    float: (on: boolean) => put(thread, on ? "float" : undefined),
    popOut: windowed ? popOut : undefined,
    open,
    attach: picked,
  };
}
