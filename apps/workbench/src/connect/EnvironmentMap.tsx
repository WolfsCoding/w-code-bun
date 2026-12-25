import {
  CircleHelp,
  Maximize,
  Minus,
  Monitor,
  PanelTop,
  Pin,
  Plus,
  Search,
  Server,
} from "@w-code/icons";
import { useRef, useState, type ReactNode } from "react";
import type { ConnectSnapshot, Machine, Presence } from "@w-code/connect/types";

export const statusLabel: Record<Presence, string> = {
  online: "Reachable",
  offline: "Offline",
  pending: "Waiting for approval",
  denied: "Request denied",
  expired: "Request expired",
  revoked: "Access revoked",
  changed: "Identity changed",
  unsupported: "Client not supported",
  paused: "Not in use",
  unchecked: "Not checked",
};
export const jobs = (n: number) => (n === 1 ? "1 active job" : n + " active jobs");

export function EnvironmentMap({
  data,
  details,
  access,
  add,
}: {
  data: ConnectSnapshot;
  details: (m: Machine) => ReactNode;
  access: () => void;
  add: () => void;
}) {
  const [selected, select] = useState(() => data.machines.find((m) => m.status === "pending")?.id ?? "");
  const [query, search] = useState("");
  const [help, toggleHelp] = useState(false);
  const [zoom, setZoom] = useState(1);
  const canvas = useRef<HTMLDivElement>(null);
  const map = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number } | undefined>(undefined);
  const machines = [{ id: "local", label: data.label }, ...data.machines];
  const matches = machines.filter((m) => m.label.toLowerCase().includes(query.trim().toLowerCase()));
  const current = data.machines.find((m) => m.id === selected);
  const links = data.machines.filter(
    (m) => m.kind === "window" && ["online", "paused"].includes(m.status),
  );
  const scale = (value: number) => setZoom(Math.min(2, Math.max(0.5, value)));
  const fit = () => {
    if (map.current && canvas.current)
      scale(
        Math.min(
          1,
          map.current.clientWidth / 638,
          map.current.clientHeight / canvas.current.offsetHeight,
        ),
      );
  };
  return (
    <>
      <div className="wc-tools">
        <label className="wc-search">
          <Search />
          <input
            type="search"
            aria-label="Find a machine"
            placeholder="Find a machine"
            value={query}
            onChange={(e) => search(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && query) {
                e.preventDefault();
                search("");
              }
              if (e.key === "Enter" && matches.length) {
                e.preventDefault();
                select(matches[0].id);
                canvas.current
                  ?.querySelectorAll<HTMLButtonElement>(".wc-node")
                  [machines.indexOf(matches[0])]?.focus();
              }
            }}
          />
        </label>
        <p role="status">
          {query.trim() &&
            (matches.length === 0
              ? "No machine by that name"
              : matches.length === 1
                ? "1 match"
                : matches.length + " matches")}
        </p>
        <button
          data-tip
          aria-label="How to use the map"
          aria-expanded={help}
          onClick={() => toggleHelp(!help)}
        >
          <CircleHelp />
        </button>
      </div>
      {help && (
        <p className="wc-hint">
          Select a machine to manage it. Use + to link another machine. A link reaches one machine and
          stops there.
        </p>
      )}
      <div
        className="wc-map"
        role="group"
        aria-label="Map of your machines"
        ref={map}
        onPointerDown={(e) => {
          if (e.pointerType !== "mouse" || e.button !== 0 || (e.target as HTMLElement).closest("button"))
            return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = {
            x: e.clientX + e.currentTarget.scrollLeft,
            y: e.clientY + e.currentTarget.scrollTop,
          };
        }}
        onPointerMove={(e) => {
          if (drag.current)
            e.currentTarget.scrollTo(drag.current.x - e.clientX, drag.current.y - e.clientY);
        }}
        onLostPointerCapture={() => (drag.current = undefined)}
      >
        <div className={"wc-canvas" + (links.length ? " has-links" : "")} ref={canvas} style={{ zoom }}>
          <div className="wc-origin">
            <p>This app</p>
            <div>
              <PanelTop />
              This device
            </div>
          </div>
          <div className="wc-nodes">
            <p>Environments</p>
            {machines.map((item, i) => {
              const m = data.machines[i - 1];
              const active = !m || (m.status === "online" && m.kind === "window");
              const offline = m && !["online", "pending", "unchecked", "paused"].includes(m.status);
              const state = !m
                ? "This device"
                : active
                  ? "In use"
                  : offline
                    ? "Offline"
                    : m.status === "paused"
                      ? "Not in use"
                      : m.status === "pending"
                        ? "Pending"
                        : "Standby";
              const detail = !m
                ? links.length
                  ? links.length + " link" + (links.length === 1 ? "" : "s") + " out"
                  : "No links out"
                : m.status === "online"
                  ? m.kind === "window"
                    ? jobs(m.activity!)
                    : m.route
                  : statusLabel[m.status];
              return (
                <div
                  key={item.id}
                  className={
                    "wc-card" +
                    (active ? " active" : offline ? " offline" : "") +
                    (matches.includes(item) ? "" : " dim")
                  }
                >
                  <div className="wc-wire">
                    <span>{state}</span>
                  </div>
                  <button
                    className="wc-node"
                    aria-pressed={selected === item.id}
                    onClick={() => select(selected === item.id ? "" : item.id)}
                  >
                    <span className="wc-glyph">{m?.kind === "runtime" ? <Server /> : <Monitor />}</span>
                    <span>
                      <strong>
                        {m?.pinned && <Pin />}
                        {item.label}
                      </strong>
                      <p data-tip={detail}>{detail}</p>
                    </span>
                  </button>
                  {!m && (
                    <button className="wc-link" data-tip aria-label="Link another machine" onClick={add}>
                      <Plus />
                    </button>
                  )}
                  {links.includes(m) && (
                    <span
                      className="wc-edge"
                      role="img"
                      aria-label={data.label + " links to " + m.label}
                      style={{ height: `calc(${i} * (100% + 16px))` }}
                    />
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
      <div className="wc-legend">
        <span>In use</span>
        <span>Standby</span>
        <span>Offline</span>
        <span>Link</span>
        <div className="wc-segments">
          <button data-tip aria-label="Zoom out" onClick={() => scale(zoom - 0.1)}>
            <Minus />
          </button>
          <button data-tip aria-label="Zoom in" onClick={() => scale(zoom + 0.1)}>
            <Plus />
          </button>
          <button data-tip aria-label="Fit the map to view" onClick={fit}>
            <Maximize />
          </button>
        </div>
      </div>
      <div className="wc-map-footer">
        {current ? (
          details(current)
        ) : selected === "local" ? (
          <div className="wc-row">
            <div>
              <strong>{data.label} · In use</strong>
              <p>{jobs(data.activity)}</p>
            </div>
            <button className="wc-action" onClick={access}>
              Sharing &amp; access
            </button>
          </div>
        ) : (
          <div className="wc-row">
            <strong>
              {machines.length} machine{machines.length === 1 ? "" : "s"}, {links.length || "no"} link
              {links.length === 1 ? "" : "s"}
            </strong>
          </div>
        )}
      </div>
    </>
  );
}
