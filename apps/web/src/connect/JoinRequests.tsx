import { useEffect, useRef, useState } from "react";
import { X } from "@w-code/icons";
import { call } from "../app/api";
import { t } from "../i18n";
import { ConnectIcon } from "./ConnectIcon";

export type Review = { page: "Sharing & access" | "Account" };
type Request = Review & { id: string; label: string };

/** Local approval codes expire after two minutes. Account requests change less often. */
export function JoinRequests({
  review,
  report,
}: {
  review: (target: Review) => void;
  report: (error: unknown) => void;
}) {
  const [request, setRequest] = useState<Request>();
  const reviewed = useRef(new Set<string>());
  const open = useRef(review);
  open.current = review;
  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    let refreshAt = 0;
    async function check() {
      try {
        const refresh = Date.now() >= refreshAt;
        const data = await call("connect", { type: refresh ? "refreshAccount" : "snapshot" });
        if (!active) return;
        if (refresh) refreshAt = Date.now() + 60000;
        const pending: Request[] = data.clients
          .filter((c) => !c.approved)
          .map((c) => ({ page: "Sharing & access", id: c.id, label: c.label }));
        if (data.account.phase === "ready") {
          for (const { label, approved } of data.account.requests)
            if (!approved) pending.push({ page: "Account", id: "account:" + label, label });
        }
        for (const id of reviewed.current)
          if (!pending.some((item) => item.id === id)) reviewed.current.delete(id);
        const next = data.requestsMutedUntil
          ? undefined
          : pending.find((item) => !reviewed.current.has(item.id));
        setRequest((old) => (old?.id === next?.id ? old : next));
      } catch {
        // Reconnect on the next poll. A stale approval should no longer be offered.
        if (active) setRequest(undefined);
      } finally {
        if (active) timer = window.setTimeout(check, 5000);
      }
    }
    void check();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, []);
  function dismiss() {
    setRequest(undefined);
    void call("connect", { type: "muteRequests" }).catch(report);
  }
  function inspect(item: Request) {
    reviewed.current.add(item.id);
    setRequest(undefined);
    open.current({ page: item.page });
  }
  const text = request && t("{machine} wants to join.", { machine: request.label });
  useEffect(() => {
    if (
      !request ||
      document.hasFocus() ||
      typeof Notification === "undefined" ||
      Notification.permission !== "granted"
    )
      return;
    let alert: Notification;
    try {
      alert = new Notification("W Connect", { body: text, icon: "/connect.svg" });
    } catch {
      // Some webviews only support service worker notifications. Keep the in-app alert.
      return;
    }
    alert.onclick = () => {
      alert.onclose = null;
      window.focus();
      inspect(request);
    };
    alert.onclose = dismiss;
    return () => {
      alert.onclose = null;
      alert.close();
    };
  }, [request]);
  return request ? (
    <div className="popup notice" data-tone="asks" role="status">
      <ConnectIcon />
      <div>
        <strong>W Connect</strong>
        <p>{text}</p>
      </div>
      <button onClick={() => inspect(request)}>{t("Review")}</button>
      <button className="notice-close" aria-label={t("Dismiss")} data-tip onClick={dismiss}>
        <X />
      </button>
    </div>
  ) : null;
}
