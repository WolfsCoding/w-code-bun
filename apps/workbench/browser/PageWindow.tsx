import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { setKeymap } from "../../../packages/preferences/keys";
import { call } from "../app/api";
import { useLanguage } from "../i18n";
import { PreferencesContext } from "../settings/context";
import { appearance } from "../settings/look";
import { paletteVars } from "../themes/palette";
import { Tooltip } from "../ui/Tooltip";
import { BrowserPane } from "./BrowserPane";
import { browser, useBrowserState } from "./client";
import {
  windowChannel,
  windowLock,
  windowName,
  type FromWindow,
  type ToWindow,
  type WindowView,
} from "./pageWindows";
import { pickedElement } from "./useBrowser";

/** The page of a window that only shows the browser of one thread. */
export function PageWindow({ thread }: { thread: string }) {
  const [view, setView] = useState<WindowView>();
  const [problem, setProblem] = useState("");
  const channel = useRef<BroadcastChannel>(null);
  const post = (message: FromWindow) => channel.current!.postMessage(message);
  const { threads } = useBrowserState(true);
  const state = threads[thread];
  const tab = state?.tabs.find((tab) => tab.id === state.active);
  useEffect(() => {
    const port = new BroadcastChannel(windowChannel);
    channel.current = port;
    const release = Promise.withResolvers<void>();
    let held = false;
    const ready = () => held && post({ to: "main", thread, type: "ready" });
    port.onmessage = ({ data }: MessageEvent<ToWindow | FromWindow>) => {
      if (data.to !== "windows") return;
      if (data.type === "hello") ready();
      else setView(data.view);
    };
    void navigator.locks.request(windowLock(thread), () => {
      held = true;
      ready();
      return release.promise;
    });
    const stop = browser.listen((event) => {
      if (event.type === "error") setProblem(event.message);
      if (event.type === "picked")
        post({
          to: "main",
          thread: event.thread,
          type: "attach",
          attachment: pickedElement(event.pick),
        });
    });
    return () => {
      stop();
      release.resolve();
      port.close();
    };
  }, [thread]);
  const title = tab?.title || "Browser";
  useEffect(() => {
    document.title = title;
    void call("windowTitle", title, windowName(thread));
  }, [title, thread]);
  useLanguage(view?.preferences.language ?? "system", console.error);
  if (!view) return null;
  const { preferences, look, desktop } = view;
  setKeymap(preferences.bindings, () => ({ isDesktop: desktop, threadOpen: true }));
  const { style, ...attributes } = appearance(preferences);
  return (
    <PreferencesContext value={preferences}>
      <div
        className="workbench wb-window"
        data-theme={look.base}
        data-palette={look.palette && ""}
        {...attributes}
        style={{ ...style, ...paletteVars(look) }}
      >
        <BrowserPane
          thread={thread}
          desktop={desktop}
          attach={(thread, attachment) => post({ to: "main", thread, type: "attach", attachment })}
          close={() => {
            post({ to: "main", thread, type: "back" });
            void call("popIn", windowName(thread));
          }}
          ownWindow
        />
        {problem && (
          <button className="popup notice" onClick={() => setProblem("")}>
            {problem}
            <X />
          </button>
        )}
        <Tooltip />
      </div>
    </PreferencesContext>
  );
}
