import { useEffect, useEffectEvent, useRef, useState, type KeyboardEvent } from "react";
import {
  AppWindow,
  ArrowLeft,
  ArrowRight,
  Camera,
  ChevronDown,
  CircleUserRound,
  ExternalLink,
  Globe,
  HatGlasses,
  PictureInPicture,
  PictureInPicture2,
  Plus,
  RefreshCw,
  RotateCw,
  SquareMousePointer,
  Video,
  X,
} from "@w-code/icons";
import type { Attachment } from "@w-code/contracts";
import {
  addressOf,
  isLoopback,
  privateProfile,
  searchUrl,
  type BrowserTab,
} from "@w-code/browser/types";
import { commandOf } from "@w-code/preferences/keys";
import { call } from "../app/api";
import { usePreferences } from "../settings/context";
import { ActionMenu, type MenuItem } from "../ui/popover";
import { TextField } from "../ui/TextField";
import { browser, useBrowserState } from "./client";
import { AgentBar } from "./AgentBar";
import { ChooseFiles, Downloads } from "./Files";
import { FindBar } from "./FindBar";
import { canRecord, useRecording } from "./recording";
import { SavedRecording } from "./SavedRecording";
import { ConsoleDrawer, PageTools, SizeBar } from "./PageTools";
import { asWebp } from "./pictures";
import { Profiles } from "./Profiles";
import { SignIns } from "./SignIns";
import { siteName, StartPage } from "./StartPage";
import { Surface } from "./Surface";
import "./browser.css";

export const nameOf = (tab: BrowserTab) => tab.title || siteName(tab.url) || "New tab";
const percent = (zoom: number) => Math.round(zoom * 100) + "%";

export function BrowserPane({
  thread,
  desktop,
  attach,
  closed,
  float,
  popOut,
  ownWindow = false,
  close,
}: {
  thread: string;
  desktop: boolean;
  attach: (thread: string, attachment: Attachment) => void;
  /** Tells which page was closed, so it can be opened again. */
  closed?: (url: string) => void;
  /** Shows the page over the conversation. */
  float?: () => void;
  /** Shows the browser in its own window. */
  popOut?: () => void;
  /** The browser has a window to itself, and closing brings it back. */
  ownWindow?: boolean;
  close: () => void;
}) {
  const { ready, device, available, threads, profiles } = useBrowserState(true);
  const state = threads[thread];
  const tabs = state?.tabs ?? [];
  const tab = tabs.find((tab) => tab.id === state.active);
  const address = useRef<HTMLInputElement>(null);
  const [focusRequest, focusPage] = useState(0);
  const [logs, showLogs] = useState(false);
  const [recording, record] = useRecording();
  const [signIns, showSignIns] = useState(false);
  /** Counts how often find was asked for. 0 is closed. */
  const [finding, find] = useState(0);
  /** The tab that is being marked up. */
  const [marked, mark] = useState<string>();
  const marking = !!tab?.url && !tab.error && marked === tab.id;
  const toggleMarking = () => mark(marking ? undefined : tab!.id);
  const pane = useRef<HTMLElement>(null);
  const [width, measure] = useState(1000);
  const [choosing, choose] = useState<HTMLElement>();
  const [managing, manage] = useState(false);
  const newTab = (profile?: string) => {
    browser.send({ type: "new", thread, profile });
    address.current?.focus();
  };
  function closeTab(tab: BrowserTab) {
    if (tab.url && tab.profile !== privateProfile) closed?.(tab.url);
    browser.send({ type: "close", tab: tab.id });
  }
  const secret = tab?.profile === privateProfile;
  const profile = profiles.find(({ id }) => id === tab?.profile);
  const { browserSearch, browserSearchUrl, browserDefaultProfile } = usePreferences();
  function go(typed: string) {
    const url = addressOf(typed, searchUrl(browserSearch, browserSearchUrl));
    if (!url) return;
    browser.send(tab ? { type: "go", tab: tab.id, url } : { type: "new", thread, url });
    focusPage((n) => n + 1);
  }
  function keys(e: KeyboardEvent) {
    if (e.defaultPrevented) return;
    const command = commandOf(e);
    if (command === "previewFocusUrl") address.current?.select();
    else if (command === "previewNew") newTab();
    else if (command === "previewClose") tab ? closeTab(tab) : close();
    else if (command === "previewRefresh" || command === "previewHardRefresh")
      tab && browser.send({ type: "reload", tab: tab.id, hard: command === "previewHardRefresh" });
    else if (tab && command === "previewBack") step(-1);
    else if (tab && command === "previewForward") step(1);
    else if (tab?.url && (command === "previewFind" || command === "find")) find((n) => n + 1);
    else if (tab?.url && command === "previewZoomIn") zoom(1);
    else if (tab?.url && command === "previewZoomOut") zoom(-1);
    else if (tab?.url && command === "previewResetZoom") zoom(0);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }
  const step = (delta: -1 | 1) => browser.send({ type: "history", tab: tab!.id, delta });
  const zoom = (step: -1 | 0 | 1) => browser.send({ type: "zoom", tab: tab!.id, step });
  const openOutside = () =>
    desktop ? void call("openLink", tab!.url) : void window.open(tab!.url, "_blank", "noopener");
  // `localhost` of another computer means nothing in the browser of this one.
  const reachable = !!tab?.url && !(device && isLoopback(new URL(tab.url).hostname));
  const screenshot = () => browser.send({ type: "screenshot", tab: tab!.id });
  const attachScreenshot = useEffectEvent(async (id: string, image: string) => {
    const shown = tabs.find((tab) => tab.id === id);
    if (!shown) return;
    attach(thread, {
      name: "Screenshot · " + nameOf(shown),
      text: `Screenshot of ${shown.url} in the built-in browser.`,
      image: await asWebp(image),
    });
  });
  useEffect(
    () =>
      browser.listen((event) => {
        if (event.type === "screenshot") void attachScreenshot(event.tab, event.image);
      }),
    [],
  );
  useEffect(() => {
    const observer = new ResizeObserver(([{ contentRect }]) => measure(contentRect.width));
    observer.observe(pane.current!);
    return () => observer.disconnect();
  }, []);
  /** There is room for every button and an address one can read. */
  const wide = width >= 520;
  const narrow = width < 400;
  const tiny = width < 260;
  const places = [
    ...(float
      ? [
          {
            label: "Float over the chat",
            icon: <PictureInPicture />,
            disabled: !tab?.url,
            action: float,
          },
        ]
      : []),
    ...(popOut ? [{ label: "Open in its own window", icon: <AppWindow />, action: popOut }] : []),
  ] satisfies MenuItem[];
  return (
    <section className="pane fill wb-browser" aria-label="Browser" ref={pane} onKeyDownCapture={keys}>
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
                onAuxClick={(e) => e.button === 1 && closeTab(item)}
              >
                {item.loading ? (
                  <RefreshCw className="wb-loading" />
                ) : item.profile === privateProfile ? (
                  <HatGlasses />
                ) : (
                  <Globe />
                )}
                <span className="clip">{nameOf(item)}</span>
              </button>
              <button aria-label={"Close " + nameOf(item)} onClick={() => closeTab(item)}>
                <X />
              </button>
            </div>
          ))}
          <button data-tip aria-label="New tab" onClick={() => newTab()}>
            <Plus />
          </button>
          <button
            className="wb-more-tabs"
            data-tip
            aria-label="Private tab and profiles"
            aria-haspopup="menu"
            aria-expanded={!!choosing}
            onClick={(e) => choose(e.currentTarget)}
          >
            <ChevronDown />
          </button>
          {choosing && (
            <ActionMenu
              anchor={choosing}
              label="New tab in"
              onClose={() => choose(undefined)}
              items={[
                {
                  label: "New private tab",
                  icon: <HatGlasses />,
                  action: () => newTab(privateProfile),
                },
                ...(browserDefaultProfile
                  ? [{ label: "New tab in Default", icon: <CircleUserRound />, action: () => newTab("") }]
                  : []),
                ...profiles.map(({ id, name }) => ({
                  label: `New tab in ${name}`,
                  icon: <CircleUserRound />,
                  action: () => newTab(id),
                })),
                { label: "Manage profiles…", separatorBefore: true, action: () => manage(true) },
              ]}
            />
          )}
        </div>
        {!narrow &&
          places.map(({ label, icon, disabled, action }) => (
            <button key={label} data-tip aria-label={label} disabled={disabled} onClick={action}>
              {icon}
            </button>
          ))}
        <button
          data-tip
          aria-label={ownWindow ? "Return to main window" : "Hide browser"}
          onClick={close}
        >
          {ownWindow ? <PictureInPicture2 /> : <X />}
        </button>
      </div>
      <div className="wb-bar">
        {!tiny && (
          <>
            <button data-tip aria-label="Back" disabled={!tab?.back} onClick={() => step(-1)}>
              <ArrowLeft />
            </button>
            <button data-tip aria-label="Forward" disabled={!tab?.forward} onClick={() => step(1)}>
              <ArrowRight />
            </button>
          </>
        )}
        <button
          data-tip
          aria-label={tab?.loading ? "Stop loading" : "Reload"}
          disabled={!tab?.url}
          onClick={(e) =>
            browser.send(
              tab!.loading
                ? { type: "stop", tab: tab!.id }
                : { type: "reload", tab: tab!.id, hard: e.shiftKey },
            )
          }
        >
          {tab?.loading ? <X /> : <RotateCw />}
        </button>
        {(secret || profile) && !narrow && (
          <span className="wb-profile" role="note" aria-label="Profile">
            {secret ? <HatGlasses /> : <CircleUserRound />}
            <span className="clip">{secret ? "Private" : profile!.name}</span>
          </span>
        )}
        <Address key={tab?.id} url={tab?.url ?? ""} input={address} go={go} />
        {tab?.url && tab.zoom !== 1 && !tiny && (
          <button
            className="wb-zoom"
            data-tip="Back to actual size"
            aria-label={`Zoom ${percent(tab.zoom)}`}
            onClick={() => browser.send({ type: "zoom", tab: tab.id, step: 0 })}
          >
            {percent(tab.zoom)}
          </button>
        )}
        {!narrow && (
          <button
            data-tip={marking ? "Stop marking up" : "Mark up the page for the agent"}
            aria-label="Mark up the page"
            aria-pressed={marking}
            className={marking ? "selected" : ""}
            disabled={!tab?.url || !!tab.error}
            onClick={toggleMarking}
          >
            <SquareMousePointer />
          </button>
        )}
        {wide && (
          <button
            data-tip="Add a screenshot to the message"
            aria-label="Screenshot"
            disabled={!tab?.url || !!tab.error}
            onClick={screenshot}
          >
            <Camera />
          </button>
        )}
        {/* A recording that runs always shows, since it has to be stopped here. */}
        {canRecord && (!narrow || recording) && (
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
        <PageTools
          tab={tab}
          console={logs}
          toggleConsole={() => showLogs(!logs)}
          find={() => find((n) => n + 1)}
          narrow={narrow}
          hidden={[
            ...(tiny
              ? [
                  {
                    label: "Back",
                    icon: <ArrowLeft />,
                    disabled: !tab?.back,
                    action: () => step(-1),
                  },
                  {
                    label: "Forward",
                    icon: <ArrowRight />,
                    disabled: !tab?.forward,
                    action: () => step(1),
                  },
                ]
              : []),
            ...(narrow
              ? [
                  ...places,
                  {
                    label: "Open in your browser",
                    icon: <ExternalLink />,
                    disabled: !reachable,
                    action: openOutside,
                  },
                  {
                    label: marking ? "Stop marking up" : "Mark up the page",
                    icon: <SquareMousePointer />,
                    disabled: !!tab?.error,
                    action: toggleMarking,
                  },
                  {
                    label: "Record a video",
                    icon: <Video />,
                    disabled: !canRecord || recording || !!tab?.error,
                    action: () => record(true),
                  },
                ]
              : []),
            ...(wide
              ? []
              : [
                  {
                    label: "Screenshot",
                    icon: <Camera />,
                    disabled: !!tab?.error,
                    action: screenshot,
                  },
                ]),
          ]}
        />
        {reachable && !narrow && (
          <button data-tip aria-label="Open in your browser" onClick={openOutside}>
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
              markup={
                marking
                  ? {
                      attach: (attachment) => attach(thread, attachment),
                      close() {
                        mark(undefined);
                        focusPage((n) => n + 1);
                      },
                    }
                  : undefined
              }
            />
            {finding > 0 && !tab.error && (
              <FindBar
                key={tab.id + "-find"}
                tab={tab}
                asked={finding}
                tiny={tiny}
                close={() => {
                  find(0);
                  focusPage((n) => n + 1);
                }}
              />
            )}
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
          <StartPage ready={ready} secret={secret} open={go} signIn={() => showSignIns(true)} />
        )}
        {state && <AgentBar thread={thread} state={state} />}
      </div>
      {logs && tab?.url && (
        <ConsoleDrawer key={tab.id + "-log"} tab={tab.id} close={() => showLogs(false)} />
      )}
      {signIns && (
        <SignIns into={tab ? tab.profile : browserDefaultProfile} close={() => showSignIns(false)} />
      )}
      {managing && <Profiles close={() => manage(false)} />}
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
        <TextField
          size="sm"
          autoFocus
          aria-label="Answer"
          value={text}
          onChange={(e) => write(e.target.value)}
        />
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
