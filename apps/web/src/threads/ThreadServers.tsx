// Adapted from T3 Code's ThreadServersPanel, using W Code's local server discovery.
import { useEffect, useState } from "react";
import { ChevronDown, ChevronUp, Globe } from "@w-code/icons";
import type { LocalServer } from "@w-code/browser/types";
import { call } from "../app/api";

const pageSize = 4;

/** Only discover servers while the section is enabled and the details card is open. */
export function useThreadServers(visible: boolean) {
  const [servers, setServers] = useState<LocalServer[]>([]);
  useEffect(() => {
    if (!visible) return;
    let active = true;
    let busy = false;
    const refresh = async () => {
      if (busy || document.hidden) return;
      busy = true;
      const next = await call("devServers").catch(() => null);
      busy = false;
      if (active) setServers(next ?? []);
    };
    void refresh();
    const timer = setInterval(refresh, 15000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      active = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [visible]);
  return servers;
}

export function ThreadServers({
  servers,
  open,
  close,
}: {
  servers: LocalServer[];
  open: (url: string) => void;
  close?: () => void;
}) {
  const [limit, setLimit] = useState(pageSize);
  const more = servers.length - limit;
  return (
    <section aria-label="Servers">
      <div className="th-detail-heading">
        <h3>Servers</h3>
      </div>
      <ul className="th-servers">
        {servers.slice(0, limit).map(({ port, url, title }) => (
          <li className="th-detail" key={port}>
            <button
              onClick={() => {
                close?.();
                open(url);
              }}
              data-tip={title + " · " + url}
            >
              <Globe />
              <span className="th-server-label">
                <span className="clip">localhost:{port}</span>
                <span className="clip">{title === "localhost:" + port ? "Local server" : title}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      {servers.length > pageSize && (
        <div className="th-detail">
          <button onClick={() => setLimit(more > 0 ? limit + pageSize : pageSize)}>
            {more > 0 ? <ChevronDown /> : <ChevronUp />}
            {more > 0 ? "Show " + Math.min(pageSize, more) + " more" : "Show less"}
          </button>
        </div>
      )}
    </section>
  );
}
