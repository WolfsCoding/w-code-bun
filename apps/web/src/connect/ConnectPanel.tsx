import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ChevronRight,
  CircleUserRound,
  Expand,
  RefreshCw,
  Server,
  Shield,
  X,
} from "@w-code/icons";
import { call } from "../app/api";
import type { ConnectAction, ConnectSnapshot } from "@w-code/connect/types";
import { Account, AddEnvironment, Environments, Sharing, type Page } from "./Connections";
import { ConnectIcon } from "./ConnectIcon";
import { setSignIn } from "./SignIn";
import type { Review } from "./JoinRequests";
import "./connect.css";

const pages = [
  ["Environments", Server],
  ["Sharing & access", Shield],
  ["Account", CircleUserRound],
] as const;
export function ConnectPanel({ review }: { review?: Review }) {
  const [page, setPage] = useState<Page>("Environments");
  useEffect(() => {
    if (review) setPage(review.page);
  }, [review]);
  const [wide, expand] = useState(false);
  const [data, setData] = useState<ConnectSnapshot>();
  const [error, setError] = useState("");
  const [disconnected, setDisconnected] = useState(false);
  const [busy, setBusy] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const modal = useRef<HTMLDialogElement>(null);
  const running = useRef(false);
  const revision = useRef(0);
  const go = (next: Page) => {
    setError("");
    setPage(next);
  };
  async function run(action: ConnectAction, background = false) {
    if (running.current) return false;
    const id = ++revision.current;
    if (!background) {
      running.current = true;
      setBusy(true);
      setError("");
    }
    try {
      const snapshot = await call("connect", action);
      if (id !== revision.current) return false;
      setData(snapshot);
      setSignIn(snapshot.signIn);
      setDisconnected(false);
      return true;
    } catch (err) {
      if (id === revision.current) {
        if (background) {
          setData(undefined);
          setDisconnected(true);
        } else setError(err instanceof Error ? err.message : "Could not load environments.");
      }
      return false;
    } finally {
      if (!background) {
        running.current = false;
        setBusy(false);
      }
    }
  }

  useEffect(() => {
    let timer: number | undefined;
    let active = false;
    let generation = 0;
    let nextRefresh = 0;
    async function poll() {
      if (!active) return;
      const current = generation;
      if (!document.hidden && !running.current) {
        const refresh = Date.now() >= nextRefresh;
        const success = await run({ type: refresh ? "refresh" : "snapshot" }, true);
        if (refresh && success) nextRefresh = Date.now() + 30000;
      }
      if (active && generation === current) timer = window.setTimeout(poll, 2000);
    }
    const observer = new IntersectionObserver(([entry]) => {
      active = entry.isIntersecting;
      generation++;
      clearTimeout(timer);
      if (active) void poll();
      else expand(false);
    });
    observer.observe(panel.current!);
    return () => {
      active = false;
      observer.disconnect();
      clearTimeout(timer);
      revision.current++;
    };
  }, []);
  useEffect(() => {
    if (wide) modal.current?.showModal();
  }, [wide]);
  const pending = data?.clients.filter((c) => !c.approved).length ?? 0;
  const context = data && { data, go, run };
  const pageBody = (
    <div className="wc-body scroll" key={page}>
      <div className="wc-page" aria-busy={busy} inert={busy}>
        {(error || disconnected) && (
          <div className="wc-error" role="alert">
            {error || "Could not load environments."}
            <button onClick={() => run({ type: "refresh" })}>Refresh</button>
          </div>
        )}
        {!data && !error && !disconnected && <p role="status">Checking W Connect…</p>}
        {context &&
          (page === "Environments" ? (
            <Environments {...context} wide={wide} />
          ) : page === "Sharing & access" ? (
            <Sharing {...context} />
          ) : page === "Account" ? (
            <Account {...context} />
          ) : (
            <AddEnvironment {...context} />
          ))}
      </div>
    </div>
  );
  const nav = (
    <nav aria-label="W Connect pages">
      {pages.map(([name, Icon]) => (
        <button key={name} onClick={() => go(name)} aria-current={page === name ? "page" : undefined}>
          <Icon />
          {name}
          {name === "Sharing & access" && pending > 0 && <b>{pending}</b>}
        </button>
      ))}
    </nav>
  );
  const back = page === "Add environment" && (
    <button data-tip aria-label="Back" onClick={() => go("Environments")}>
      <ArrowLeft />
    </button>
  );
  const refresh = (
    <button data-tip aria-label="Refresh" disabled={busy} onClick={() => run({ type: "refresh" })}>
      <RefreshCw />
    </button>
  );
  return (
    <div ref={panel} className="wc-connect wc-compact">
      <div className="panel-title row">
        <ConnectIcon />W Connect
        <span className="fill" />
        {refresh}
        <button data-tip aria-label="Expand W Connect" onClick={() => expand(true)}>
          <Expand />
        </button>
      </div>
      {wide ? (
        <dialog
          ref={modal}
          className="wc-connect wc-dialog"
          aria-label="W Connect"
          onCancel={(e) => {
            if (page === "Add environment") {
              e.preventDefault();
              go("Environments");
            }
          }}
          onClose={() => expand(false)}
          onClick={(e) => {
            if (e.target === e.currentTarget) modal.current?.close();
          }}
        >
          <div className="wc-side">
            <strong>
              <ConnectIcon />W Connect
            </strong>
            <p>Connections</p>
            {nav}
          </div>
          <div className="wc-content">
            <header>
              {back}
              <span>Connections</span>
              <ChevronRight />
              {page}
              <span className="fill" />
              {refresh}
              <button data-tip aria-label="Close" onClick={() => modal.current?.close()}>
                <X />
              </button>
            </header>
            {pageBody}
          </div>
        </dialog>
      ) : (
        <>
          {page === "Add environment" ? <header>{back}Add environment</header> : nav}
          {pageBody}
        </>
      )}
    </div>
  );
}
