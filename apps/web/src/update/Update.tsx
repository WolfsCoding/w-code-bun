import { useEffect, useRef, useState } from "react";
import type { UpdateState } from "@w-code/contracts/update";
import { call } from "../app/api";
import { Popover } from "../ui/popover";
import { ConfirmDialog } from "../ui/dialogs";
import { DesktopUpdateStatusIcon } from "./DesktopUpdateStatusIcon";
import { SidebarUpdateReleaseNotes } from "./SidebarUpdateReleaseNotes";
import "./update.css";

/** Follows the app's updater. The host has no way to push, so the page asks. */
export function useUpdate(every: number) {
  const [update, setUpdate] = useState<UpdateState | null>(null);
  const [error, setError] = useState("");
  const active = useRef(true);
  const read = () =>
    call("updateState").then(
      (next) => active.current && setUpdate(next),
      // The app is restarting or another call reports the fault.
      () => {},
    );
  useEffect(() => {
    if (!every) return;
    active.current = true;
    void read();
    const timer = setInterval(read, every);
    addEventListener("focus", read);
    return () => {
      active.current = false;
      clearInterval(timer);
      removeEventListener("focus", read);
    };
  }, [every]);
  function act(method: "checkForUpdate" | "downloadUpdate") {
    setError("");
    const done = call(method).catch((e) => setError(e instanceof Error ? e.message : String(e)));
    void read();
    void done.then(read);
  }
  return { update, error: error || update?.error, act, read };
}

export const waiting = (running: number) =>
  running === 1
    ? `${running} agent is working. The update waits until it is done.`
    : `${running} agents are working. The update waits until they are done.`;

// T3 Code's SidebarUpdatePill interaction, backed by W Code's signed native updater.
export function UpdateNotice() {
  const [anchor, open] = useState<HTMLElement>();
  const [review, confirm] = useState<UpdateState>();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const { update, error, act } = useUpdate(anchor ? 500 : 3000);
  const cancelClose = () => clearTimeout(timer.current);
  useEffect(() => cancelClose, []);
  if (!update) return null;
  const { phase, next, running, downloads, downloadPercent } = update;
  const ready = phase === "ready";
  const downloading = phase === "downloading";
  const busy = downloading || phase === "checking" || phase === "installing";
  const status = busy
    ? downloading
      ? "downloading"
      : "checking"
    : downloads
      ? "everything"
      : ready
        ? "downloaded"
        : next
          ? "available"
          : "idle";
  const title = downloads
    ? "Manual update required"
    : downloading
      ? "Downloading update" + (downloadPercent == null ? "" : " (" + Math.floor(downloadPercent) + "%)")
      : phase === "installing"
        ? "Restarting…"
        : phase === "checking"
          ? "Checking for updates…"
          : ready
            ? "Update ready to install"
            : next
              ? "Update ready to download"
              : error || (update.checkedAt ? "Up to date" : "Check for updates");
  const label = ready
    ? "Update " + next + " downloaded. Click to restart and install."
    : phase === "available"
      ? "Update " + next + " ready to download"
      : title;
  const show = (button: HTMLElement) => {
    cancelClose();
    if (!review) open(button);
  };
  const hide = () => {
    cancelClose();
    timer.current = setTimeout(() => open(undefined), 150);
  };
  function action() {
    if (!update || busy || (ready && running)) return;
    if (downloads) return void call("openLink", downloads);
    if (!ready) return act(next ? "downloadUpdate" : "checkForUpdate");
    open(undefined);
    confirm(update);
  }
  return (
    <>
      <button
        type="button"
        className="update-icon"
        data-status={status}
        aria-label={label}
        aria-disabled={!!(busy || (ready && running))}
        aria-expanded={!!anchor}
        aria-haspopup="dialog"
        onMouseEnter={(e) => show(e.currentTarget)}
        onMouseLeave={hide}
        onFocus={(e) => {
          if (e.currentTarget.matches(":focus-visible")) show(e.currentTarget);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") open(undefined);
        }}
        onClick={action}
      >
        <DesktopUpdateStatusIcon status={status} isCheckAnimating downloadPercent={downloadPercent} />
      </button>
      {anchor && !review && (
        <Popover
          anchor={anchor}
          side="top"
          align="center"
          label="Update release notes"
          className="update-notice"
          initialFocus="none"
          onClose={() => open(undefined)}
          onMouseEnter={cancelClose}
          onMouseLeave={hide}
        >
          <SidebarUpdateReleaseNotes state={update} title={title} />
          {error && next && <p role="alert">{error}</p>}
          {ready && !!running && <p role="status">{waiting(running)}</p>}
          {downloads && <button onClick={action}>Open downloads</button>}
        </Popover>
      )}
      {review && (
        <ConfirmDialog
          close={() => confirm(undefined)}
          dialog={{
            title: "Install update " + review.next + " and restart W Code?",
            description: "Open terminals will close. Make sure you're ready before continuing.",
            confirmLabel: "Restart now",
            initialFocus: "confirm",
            onConfirm: () => call("installUpdate", review.next),
          }}
        >
          <SidebarUpdateReleaseNotes state={review} title="Update ready to install" />
        </ConfirmDialog>
      )}
    </>
  );
}
