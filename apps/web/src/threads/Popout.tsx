// Follows T3 Code's ThreadPopoutHost.
import { useBroadcastMode, broadcastTitle } from "../settings/broadcast";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppWindow, PictureInPicture2 } from "@w-code/icons";
import { setKeymap } from "@w-code/preferences/keys";
import { setAccounts } from "../agents/accounts";
import { setLeftCommands } from "../agents/leftCommands";
import { call } from "../app/api";
import { Announcer } from "../chat/Announcer";
import { Chat } from "../chat/Chat";
import { useHeldSends } from "../chat/heldSends";
import { useLanguage } from "../i18n";
import { PolicyContext } from "../policy/Managed";
import { PreferencesContext } from "../settings/context";
import { appearance } from "../settings/look";
import { paletteVars } from "../themes/palette";
import { Tooltip } from "../ui/Tooltip";
import { useLimits } from "../usage/limits";
import { WorkspaceContext, workspaceOf, type ProjectActions } from "../app/workspace";
import {
  applyChange,
  popoutChannel,
  popoutLock,
  type PopoutActions,
  type PopoutCall,
  type PopoutView,
  type ToMain,
  type ToPopout,
} from "./popouts";

/** What the main window shows for a thread that is open in its own window. */
export function PoppedOut({ show, bringBack }: { show: () => void; bringBack: () => void }) {
  return (
    <div className="th-popped-out">
      <strong>This thread is in its own window</strong>
      <div>
        <button className="wc-primary" onClick={bringBack}>
          Bring back here
        </button>
        <button onClick={show}>Show window</button>
      </div>
    </div>
  );
}

const nothing = () => {};
const never = async () => {};

/** The page of a thread's own window. The main window holds its state, see usePopouts. */
export function Popout({ id }: { id: string }) {
  const [view, setView] = useState<PopoutView>();
  const limits = useLimits();
  const channel = useRef<BroadcastChannel>(null);
  const post = (message: ToMain) => channel.current?.postMessage(message);
  useEffect(() => {
    const port = new BroadcastChannel(popoutChannel);
    channel.current = port;
    const release = new AbortController();
    let held = false;
    const ready = () => {
      if (!held) return;
      post({ to: "main", id, type: "ready" });
      focus();
    };
    const focus = () => post({ to: "main", id, type: "focus", focused: document.hasFocus() });
    port.onmessage = ({ data }: MessageEvent<ToMain | ToPopout>) => {
      if (data.to === "popouts") ready();
      else if (data.to === "popout" && data.id === id) {
        if (data.change.view.accounts) setAccounts(data.change.view.accounts);
        if (data.change.view.commands) setLeftCommands(data.change.view.commands);
        setView((old) => applyChange(old, data.change));
      }
    };
    void navigator.locks.request(popoutLock(id), () => {
      held = true;
      ready();
      return new Promise<void>((resolve) => release.signal.addEventListener("abort", () => resolve()));
    });
    window.addEventListener("focus", focus);
    window.addEventListener("blur", focus);
    return () => {
      release.abort();
      port.close();
      window.removeEventListener("focus", focus);
      window.removeEventListener("blur", focus);
    };
  }, [id]);
  useBroadcastMode(!!view?.preferences.broadcastMode);
  const title = view?.preferences.broadcastMode ? broadcastTitle(view.thread.title) : view?.thread.title;
  useEffect(() => {
    if (title === undefined) return;
    document.title = title;
    void call("windowTitle", title, id);
  }, [id, title]);
  const ask = useCallback(
    <Name extends keyof PopoutActions>(name: Name, ...args: Parameters<PopoutActions[Name]>) =>
      post({ to: "main", id, type: "call", name, args } as ToMain & PopoutCall),
    [id],
  );
  useHeldSends(view ? [view.thread] : [], (_, how) => ask("send", how));
  useLanguage(view?.preferences.language ?? "system", console.error);
  const workspace = view && workspaceOf(view.thread, [view.project]);
  if (!view || !workspace) return null;
  const { thread, preferences, look, scratch, requests = [], status } = view;
  setKeymap(preferences.bindings, () => ({
    isDesktop: true,
    threadOpen: true,
    threadRunning: !!status,
  }));
  const { style, ...attributes } = appearance(preferences);
  const projects: ProjectActions = {
    ...{ list: [view.project], groups: [], every: [], archived: [], scratch },
    ...{ setScope: nothing, choose: nothing, open: nothing, add: nothing, remove: nothing },
    ...{
      archive: never,
      restore: never,
      changeFolder: nothing,
      update: async () => false,
      settings: nothing,
      newThread: nothing,
    },
  };
  const page = (
    <PreferencesContext value={preferences}>
      <WorkspaceContext.Provider value={workspace}>
        <div
          className="workbench th-popout"
          data-theme={look.base}
          data-palette={look.palette && ""}
          {...attributes}
          style={{ ...style, ...paletteVars(look) }}
        >
          <main className="pane right full-chat">
            <Chat
              {...{ thread, projects, requests, limits }}
              info={view.info}
              status={status ? { [id]: status } : {}}
              titling={view.titling}
              threads={[thread]}
              suggestion={view.suggestion}
              dismissSuggestion={() => ask("dismissSuggestion")}
              stash={view.stash}
              setStash={(entries) => ask("stash", entries)}
              delegates={{
                ...{ threads: [], requests: {}, respond: never },
                ...{ open: nothing, cancel: nothing },
              }}
              patch={(change) => {
                const changes = typeof change === "function" ? change(thread) : change;
                setView((old) => old && { ...old, thread: { ...old.thread, ...changes } });
                ask("patch", changes);
              }}
              setFavoriteModels={(models) => ask("favorites", models)}
              setChatDiffs={(show) => ask("chatDiffs", show)}
              send={(how) => ask("send", how)}
              sendQueued={(item) => ask("sendQueued", item)}
              resume={(prompt) => ask("resume", prompt)}
              openDiff={(turn, step) => ask("review", turn, step)}
              cancel={() => ask("cancel")}
              fork={(through) => ask("fork", through)}
              openParent={() => ask("openParent")}
              open={(path, line) => ask("open", path, line)}
              respond={async (request, answer) => {
                if (!("secrets" in answer)) return ask("respond", request, answer);
                if (!(await call("respondSecret", id, request, answer.secrets)))
                  throw Error("This request is no longer active.");
              }}
              onReviewTurn={(turn, step, file) => ask("review", turn, step, file)}
              onFilesRestored={(removed) => ask("restored", removed)}
              unsaved={(path) =>
                view.unsaved.some((open) =>
                  workspace.root.includes("\\")
                    ? open.toLowerCase() === path.toLowerCase()
                    : open === path,
                )
              }
              branch={view.branch}
              moveTo={nothing}
              tools={
                <>
                  <button
                    data-tip
                    aria-label="Show main window"
                    onClick={() => void call("showMainWindow")}
                  >
                    <AppWindow />
                  </button>
                  <button
                    data-tip
                    aria-label="Return to main window"
                    onClick={() => void call("popIn", id)}
                  >
                    <PictureInPicture2 />
                  </button>
                </>
              }
            />
          </main>
          <Announcer busy={status ?? ""} messages={thread.messages} />
          <Tooltip />
        </div>
      </WorkspaceContext.Provider>
    </PreferencesContext>
  );
  return <PolicyContext value={view.info.policy}>{page}</PolicyContext>;
}
