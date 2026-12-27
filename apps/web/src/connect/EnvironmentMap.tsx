import {
  CircleHelp,
  Cloud,
  Laptop,
  Maximize,
  Minus,
  Monitor,
  PanelTop,
  Pin,
  Plus,
  Server,
} from "@w-code/icons";
import { useRef, useState, type ReactNode } from "react";
import type { ConnectSnapshot, Machine, Presence } from "@w-code/connect/types";
import { SearchField } from "../ui/TextField";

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
  link,
  linkable = [],
  linked = [],
  hideLocal = false,
  icons = {},
}: {
  data: ConnectSnapshot;
  details: (m: Machine) => ReactNode;
  access?: () => void;
  link?: (ids: string[]) => void;
  linkable?: string[];
  linked?: string[];
  hideLocal?: boolean;
  icons?: Record<string, "desktop" | "laptop" | "server" | "cloud" | undefined>;
  add?: () => void;
}) {
  const [selected, select] = useState(() => data.machines.find((m) => m.status === "pending")?.id ?? "");
  const [query, search] = useState("");
  const [help, toggleHelp] = useState(false);
  const [zoom, setZoom] = useState(1);
  const canvas = useRef<HTMLDivElement>(null);
  const map = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number } | undefined>(undefined);
  const [picked, pick] = useState<string[]>([]);
  const checked = picked.filter((id) => linkable.includes(id));
  const toggle = (id: string) =>
    pick(checked.includes(id) ? checked.filter((item) => item !== id) : [...checked, id]);
  const machines = hideLocal ? data.machines : [{ id: "local", label: data.label }, ...data.machines];
  const client = data.desktop ? "This device" : "This browser";
  const [linking, start] = useState(false);
  const [box, draw] = useState<{
    x: number;
    y: number;
    left: number;
    top: number;
    width: number;
    height: number;
  }>();
  const matches = machines.filter((m) => m.label.toLowerCase().includes(query.trim().toLowerCase()));
  const current = data.machines.find((m) => m.id === selected);
  const links = data.machines.filter(
    (m) => linked.includes(m.id) || (m.kind === "window" && ["online", "paused"].includes(m.status)),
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
        <SearchField
          size="sm"
          type="search"
          aria-label={link ? "Find a machine on the map" : "Find a machine"}
          placeholder="Find a machine"
          value={query}
          onChange={(e) => search(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Escape" && query) {
              e.stopPropagation();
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
        <p role="status">
          {query.trim() &&
            (matches.length === 0
              ? "No machine by that name"
              : matches.length === 1
                ? "1 match"
                : matches.length + " matches")}
        </p>
        {checked.length > 0 && (
          <>
            <span role="status">{checked.length} selected</span>
            <button onClick={() => pick([])}>Clear</button>
          </>
        )}
        {link && linkable.length > 1 && (
          <button
            className="wc-action"
            data-tip="Shift-click or Shift-drag to select several"
            onClick={() => link(checked)}
          >
            Link several…
          </button>
        )}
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
          Select a machine to manage it. Use + to link another machine.{" "}
          {link &&
            "Drag a plus onto a machine to link them. Shift-click or Shift-drag to select several."}{" "}
          A link reaches one machine and stops there.
        </p>
      )}
      <div
        className="wc-map"
        role="group"
        aria-label="Map of your machines"
        ref={map}
        onKeyDown={(e) => {
          const nodes = [...canvas.current!.querySelectorAll<HTMLButtonElement>(".wc-node")];
          const index = nodes.indexOf(e.target as HTMLButtonElement);
          if (e.key === "+" || e.key === "=") scale(zoom + 0.1);
          else if (e.key === "-") scale(zoom - 0.1);
          else if (e.key === "0") fit();
          else if (e.key === "Escape" && (selected || checked.length)) {
            select("");
            pick([]);
            e.stopPropagation();
          } else if (index >= 0 && e.key === " " && linkable.includes(machines[index].id))
            toggle(machines[index].id);
          else if (e.key === "ArrowDown" || e.key === "ArrowRight")
            nodes[Math.min(nodes.length - 1, index + 1)]?.focus();
          else if (e.key === "ArrowUp" || e.key === "ArrowLeft") nodes[Math.max(0, index - 1)]?.focus();
          else return;
          e.preventDefault();
        }}
        onWheel={(e) => {
          if (e.ctrlKey || e.metaKey) scale(zoom - Math.sign(e.deltaY) * 0.1);
        }}
        onPointerUp={(e) => {
          if (!box) return;
          const rect = e.currentTarget.getBoundingClientRect();
          const x = rect.left + box.left,
            y = rect.top + box.top;
          const targets = Array.from(
            e.currentTarget.querySelectorAll<HTMLButtonElement>(".wc-node"),
          ).flatMap((node, i) => {
            const r = node.getBoundingClientRect();
            const id = machines[i].id;
            return linkable.includes(id) &&
              x <= r.right &&
              x + box.width >= r.left &&
              y <= r.bottom &&
              y + box.height >= r.top
              ? [id]
              : [];
          });
          pick([...new Set([...checked, ...targets])]);
          draw(undefined);
        }}
        onPointerDown={(e) => {
          if (e.pointerType !== "mouse" || e.button !== 0 || (e.target as HTMLElement).closest("button"))
            return;
          e.currentTarget.setPointerCapture(e.pointerId);
          if (link && e.shiftKey) {
            const rect = e.currentTarget.getBoundingClientRect();
            const x = e.clientX - rect.left,
              y = e.clientY - rect.top;
            draw({ x, y, left: x, top: y, width: 0, height: 0 });
            return;
          }
          drag.current = {
            x: e.clientX + e.currentTarget.scrollLeft,
            y: e.clientY + e.currentTarget.scrollTop,
          };
        }}
        onPointerMove={(e) => {
          if (box) {
            const rect = e.currentTarget.getBoundingClientRect();
            const x = e.clientX - rect.left,
              y = e.clientY - rect.top;
            draw({
              ...box,
              left: Math.min(x, box.x),
              top: Math.min(y, box.y),
              width: Math.abs(x - box.x),
              height: Math.abs(y - box.y),
            });
          }
          if (drag.current)
            e.currentTarget.scrollTo(drag.current.x - e.clientX, drag.current.y - e.clientY);
        }}
        onLostPointerCapture={() => {
          drag.current = undefined;
          draw(undefined);
        }}
      >
        {box && (
          <div
            className="env-selection"
            style={{
              left: box.left + (map.current?.scrollLeft ?? 0),
              top: box.top + (map.current?.scrollTop ?? 0),
              width: box.width,
              height: box.height,
            }}
          />
        )}
        <div className={"wc-canvas" + (links.length ? " has-links" : "")} ref={canvas} style={{ zoom }}>
          <div className="wc-origin">
            <p>This app</p>
            <div>
              <button aria-pressed={selected === "client"} onClick={() => select("client")}>
                <PanelTop />
                {client}
              </button>
            </div>
          </div>
          <div className="wc-nodes">
            <p>Environments</p>
            {machines.map((item, i) => {
              const m = data.machines[hideLocal ? i : i - 1];
              const Icon = { desktop: Monitor, laptop: Laptop, server: Server, cloud: Cloud }[
                icons[item.id] ?? (m?.kind === "runtime" ? "server" : "desktop")
              ];
              const active =
                !m || (m.status === "online" && (m.kind === "window" || m.id.startsWith("machine:")));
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
                    data-picked={checked.includes(item.id)}
                    onDragOver={(e) => {
                      if (linking && linkable.includes(item.id)) e.preventDefault();
                    }}
                    onDrop={(e) => {
                      if (linking && linkable.includes(item.id)) {
                        e.preventDefault();
                        link?.(checked.includes(item.id) ? checked : [item.id]);
                      }
                    }}
                    aria-pressed={selected === item.id}
                    onClick={(e) =>
                      e.shiftKey && linkable.includes(item.id)
                        ? toggle(item.id)
                        : select(selected === item.id ? "" : item.id)
                    }
                  >
                    <span className="wc-glyph">
                      <Icon />
                    </span>
                    <span>
                      <strong>
                        {m?.pinned && <Pin />}
                        {item.label}
                      </strong>
                      <p data-tip={detail}>{detail}</p>
                    </span>
                  </button>
                  {!m && (link || add) && (
                    <button
                      className="wc-link"
                      data-tip
                      aria-label={
                        link ? "Link " + data.label + " to another machine" : "Link another machine"
                      }
                      draggable={!!link}
                      onDragStart={(e) => {
                        e.dataTransfer.setData("text/plain", "link");
                        start(true);
                      }}
                      onDragEnd={() => start(false)}
                      onClick={() => (link ? link(checked) : add?.())}
                    >
                      <Plus />
                    </button>
                  )}
                  {!hideLocal && links.includes(m) && (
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
      <div
        className="wc-map-footer"
        id={link ? "pref-linked-environments" : undefined}
        tabIndex={-1}
        role="region"
        aria-label="Details"
      >
        {current ? (
          details(current)
        ) : selected === "client" ? (
          <div className="wc-row">
            <div>
              <strong>
                {client} · {machines.length - data.machines.filter((m) => m.status !== "online").length}{" "}
                of {machines.length} connected
              </strong>
              <p>Each line from here is a saved route to an environment.</p>
            </div>
          </div>
        ) : selected === "local" ? (
          <div className="wc-row">
            <div>
              <strong>{data.label} · In use</strong>
              <p>{jobs(data.activity)}</p>
            </div>
            {access && (
              <button className="wc-action" onClick={access}>
                Sharing &amp; access
              </button>
            )}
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
