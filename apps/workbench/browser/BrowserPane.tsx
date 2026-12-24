import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  ArrowLeft,
  ArrowRight,
  ExternalLink,
  Globe,
  Plus,
  RefreshCw,
  RotateCw,
  SquareMousePointer,
  Video,
  X,
} from "lucide-react";
import type { Attachment } from "../../../packages/protocol";
import { addressOf, type BrowserTab, type LocalServer } from "../../../packages/browser/types";
import { call } from "../app/api";
import { browser, useBrowserState } from "./client";
import { AgentBar } from "./AgentBar";
import { ChooseFiles, Downloads } from "./Files";
import { canRecord } from "./recording";
import { SavedRecording } from "./SavedRecording";
import { ConsoleDrawer, PageTools, SizeBar } from "./PageTools";
import { SignIns } from "./SignIns";
import { Surface } from "./Surface";
import "./browser.css";

const siteName = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/$/, "");
const nameOf = (tab: BrowserTab) => tab.title || siteName(tab.url) || "New tab";

export function BrowserPane({
  thread,
  desktop,
  attach,
  close,
}: {
  thread: string;
  desktop: boolean;
  attach: (thread: string, attachment: Attachment) => void;
  close: () => void;
}) {
  const { ready, available, threads } = useBrowserState(true);
  const state = threads[thread];
  const tabs = state?.tabs ?? [];
  const tab = tabs.find((tab) => tab.id === state.active);
  const address = useRef<HTMLInputElement>(null);
  const [focusRequest, focusPage] = useState(0);
  const [logs, showLogs] = useState(false);
  const [recording, record] = useState(false);
  const [signIns, showSignIns] = useState(false);
  const newTab = () => {
    browser.send({ type: "new", thread });
    address.current?.focus();
  };
  function go(typed: string) {
    const url = addressOf(typed);
    if (!url) return;
    browser.send(tab ? { type: "go", tab: tab.id, url } : { type: "new", thread, url });
    focusPage((n) => n + 1);
  }
  function keys(e: KeyboardEvent) {
    if (e.defaultPrevented) return;
    const key = e.key.toLowerCase();
    const mod = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey;
    if (mod && key === "l") address.current?.select();
    else if (mod && key === "t") newTab();
    else if (mod && key === "w") tab ? browser.send({ type: "close", tab: tab.id }) : close();
    else if ((mod && key === "r") || key === "f5") tab && browser.send({ type: "reload", tab: tab.id });
    else if (tab && e.altKey && key === "arrowleft")
      browser.send({ type: "history", tab: tab.id, delta: -1 });
    else if (tab && e.altKey && key === "arrowright")
      browser.send({ type: "history", tab: tab.id, delta: 1 });
    else return;
    e.preventDefault();
    e.stopPropagation();
  }
  return (
    <section className="pane fill wb-browser" aria-label="Browser" onKeyDownCapture={keys}>
      <div className="tabs">
        <div className="row tab-strip fill" role="tablist" aria-label="Browser tabs">
          {tabs.map((item) => (
            <div className={"row tab" + (item === tab ? " active" : "")} key={item.id}>
              <button
                role="tab"
                aria-selected={item === tab}
                className="fill"
                data-tip={item.url || undefined}
                onClick={() => browser.send({ type: "select", tab: item.id })}
                onAuxClick={(e) => e.button === 1 && browser.send({ type: "close", tab: item.id })}
              >
                {item.loading ? <RefreshCw className="wb-loading" /> : <Globe />}
                <span className="clip">{nameOf(item)}</span>
              </button>
              <button
                aria-label={"Close " + nameOf(item)}
                onClick={() => browser.send({ type: "close", tab: item.id })}
              >
                <X />
              </button>
            </div>
          ))}
          <button data-tip aria-label="New tab" onClick={newTab}>
            <Plus />
          </button>
        </div>
        <button data-tip aria-label="Hide browser" onClick={close}>
          <X />
        </button>
      </div>
      <div className="wb-bar">
        <button
          data-tip
          aria-label="Back"
          disabled={!tab?.back}
          onClick={() => browser.send({ type: "history", tab: tab!.id, delta: -1 })}
        >
          <ArrowLeft />
        </button>
        <button
          data-tip
          aria-label="Forward"
          disabled={!tab?.forward}
          onClick={() => browser.send({ type: "history", tab: tab!.id, delta: 1 })}
        >
          <ArrowRight />
        </button>
        <button
          data-tip
          aria-label={tab?.loading ? "Stop loading" : "Reload"}
          disabled={!tab?.url}
          onClick={() => browser.send({ type: tab!.loading ? "stop" : "reload", tab: tab!.id })}
        >
          {tab?.loading ? <X /> : <RotateCw />}
        </button>
        <Address key={tab?.id} url={tab?.url ?? ""} input={address} go={go} />
        <button
          data-tip={tab?.picking ? "Stop picking" : "Pick an element for the agent"}
          aria-label="Pick an element"
          aria-pressed={!!tab?.picking}
          className={tab?.picking ? "selected" : ""}
          disabled={!tab?.url || !!tab.error}
          onClick={() => browser.send({ type: "pick", tab: tab!.id, on: !tab!.picking })}
        >
          <SquareMousePointer />
        </button>
        {canRecord && (
          <button
            data-tip={recording ? "Stop recording" : "Record a video of the page"}
            aria-label="Record"
            aria-pressed={recording}
            className={recording ? "wb-recording" : ""}
            disabled={!tab?.url || (!!tab.error && !recording)}
            onClick={() => record(!recording)}
          >
            <Video />
          </button>
        )}
        <PageTools tab={tab} console={logs} toggleConsole={() => showLogs(!logs)} />
        {tab?.url && (
          <button
            data-tip
            aria-label="Open in your browser"
            onClick={() =>
              desktop ? void call("openLink", tab.url) : void window.open(tab.url, "_blank", "noopener")
            }
          >
            <ExternalLink />
          </button>
        )}
      </div>
      {tab?.url && tab.viewport && <SizeBar key={tab.id + "-size"} tab={tab} size={tab.viewport} />}
      {state?.recording && (
        <SavedRecording thread={thread} recording={state.recording} desktop={desktop} attach={attach} />
      )}
      {state && <Downloads downloads={state.downloads} />}
      {tab?.files && <ChooseFiles key={tab.id + "-files"} tab={tab} request={tab.files} />}
      <div className="wb-body fill">
        {!available ? (
          <div className="welcome fill">
            <strong>No browser found</strong>
            <p>
              The built-in browser uses Microsoft Edge, Google Chrome or Chromium. Install one of them.
            </p>
          </div>
        ) : tab?.url ? (
          <div className="wb-stage fill">
            <Surface
              key={tab.id}
              tab={tab}
              agent={!!state.agent}
              focusRequest={focusRequest}
              recording={recording}
              recorded={() => record(false)}
            />
            {tab.error && (
              <div className="welcome wb-error" role="alert">
                <strong>This page did not open</strong>
                <p>{tab.error}</p>
                <button onClick={() => browser.send({ type: "reload", tab: tab.id })}>
                  <RotateCw /> Try again
                </button>
              </div>
            )}
            {tab.notice && (
              <p className="wb-notice" role="status">
                {tab.notice}
              </p>
            )}
            {tab.dialog && <PageDialog key={tab.dialog.message} tab={tab} />}
          </div>
        ) : (
          <StartPage ready={ready} open={go} signIn={() => showSignIns(true)} />
        )}
        {state && <AgentBar thread={thread} state={state} />}
      </div>
      {logs && tab?.url && (
        <ConsoleDrawer key={tab.id + "-log"} tab={tab.id} close={() => showLogs(false)} />
      )}
      {signIns && <SignIns close={() => showSignIns(false)} />}
    </section>
  );
}

function Address({
  url,
  input,
  go,
}: {
  url: string;
  input: React.RefObject<HTMLInputElement | null>;
  go: (typed: string) => void;
}) {
  // What is being typed. Null shows the address of the page.
  const [typed, type] = useState<string | null>(null);
  return (
    <form
      className="fill"
      onSubmit={(e) => {
        e.preventDefault();
        if (!addressOf(typed ?? url)) return;
        type(null);
        go(typed ?? url);
      }}
    >
      <input
        ref={input}
        aria-label="Address"
        placeholder="Search or enter an address"
        spellCheck={false}
        autoComplete="off"
        value={typed ?? url}
        autoFocus={!url}
        onChange={(e) => type(e.target.value)}
        onFocus={(e) => e.target.select()}
        onBlur={() => type(null)}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          type(null);
          e.stopPropagation();
        }}
      />
    </form>
  );
}

function StartPage({
  ready,
  open,
  signIn,
}: {
  ready: boolean;
  open: (url: string) => void;
  signIn: () => void;
}) {
  const [servers, found] = useState<LocalServer[]>();
  useEffect(() => {
    if (!ready) return;
    const look = () => browser.send({ type: "servers" });
    const stop = browser.listen((event) => event.type === "servers" && found(event.servers));
    look();
    // A dev server that starts now should show up without a click.
    const timer = setInterval(look, 5000);
    return () => {
      stop();
      clearInterval(timer);
    };
  }, [ready]);
  return (
    <div className="welcome fill wb-start">
      <Globe />
      {servers?.length ? (
        <>
          <strong>Local servers</strong>
          <div className="wb-servers">
            {servers.map(({ port, url, title }) => (
              <button key={port} onClick={() => open(url)}>
                <span className="clip">{title}</span>
                <kbd>localhost:{port}</kbd>
              </button>
            ))}
          </div>
        </>
      ) : (
        <>
          <strong>No page open</strong>
          <p>Enter an address above, or run a dev script. Local servers show up here.</p>
        </>
      )}
      <button className="wb-import" disabled={!ready} onClick={signIn}>
        Import sign-ins…
      </button>
    </div>
  );
}

function PageDialog({ tab }: { tab: BrowserTab }) {
  const { type, message, value } = tab.dialog!;
  const [text, write] = useState(value);
  const answer = (accept: boolean) =>
    browser.send({
      type: "dialog",
      tab: tab.id,
      accept,
      ...(type === "prompt" ? { value: text } : {}),
    });
  return (
    <form
      className="wb-dialog popup"
      role="alertdialog"
      aria-label="Message from the page"
      onSubmit={(e) => {
        e.preventDefault();
        answer(true);
      }}
      onKeyDown={(e) => e.key === "Escape" && answer(false)}
    >
      <small>{siteName(tab.url)} says</small>
      <p>{type === "beforeunload" ? "Leave this page? Changes you made may not be saved." : message}</p>
      {type === "prompt" && (
        <input autoFocus aria-label="Answer" value={text} onChange={(e) => write(e.target.value)} />
      )}
      <div className="row">
        {type !== "alert" && (
          <button type="button" onClick={() => answer(false)}>
            {type === "beforeunload" ? "Stay" : "Cancel"}
          </button>
        )}
        <button className="primary" autoFocus={type !== "prompt"}>
          {type === "beforeunload" ? "Leave" : "OK"}
        </button>
      </div>
    </form>
  );
}
