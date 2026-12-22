import { useState, useRef, type ReactNode } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Cloud,
  Ellipsis,
  Monitor,
  Pencil,
  Pin,
  Plus,
  Server,
  Trash2,
  Unplug,
} from "lucide-react";
import type { ConnectAction, ConnectSnapshot, Machine } from "../../../packages/connect/types";
import { EnvironmentMap, jobs, statusLabel } from "./EnvironmentMap";
import { ConnectAccount } from "./SignIn";

export type Page = "Environments" | "Sharing & access" | "Account" | "Add environment";
export type Context = {
  data: ConnectSnapshot;
  go: (page: Page) => void;
  run: (action: ConnectAction) => Promise<boolean>;
};

function Row({
  title,
  detail,
  children,
}: {
  title: ReactNode;
  detail: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="wc-row">
      <div>
        <strong>{title}</strong>
        <p>{detail}</p>
      </div>
      {children}
    </div>
  );
}

function MachineRow({ m, run }: { m: Machine; run: Context["run"] }) {
  const [menu, open] = useState(false);
  const [confirm, remove] = useState(false);
  const more = useRef<HTMLButtonElement>(null);
  const { id, status } = m;
  const detail =
    status === "pending"
      ? "Compare " + m.confirmation + " in Sharing & access on the other window. Expires in 2 minutes."
      : status === "changed"
        ? "The environment at this address changed. Remove it before adding it again."
        : status === "revoked"
          ? "Access ended. The other window must be open and discoverable to reconnect."
          : m.kind === "runtime"
            ? m.route + " · Public status only"
            : m.activity !== undefined
              ? jobs(m.activity)
              : m.route;
  if (confirm)
    return (
      <Row title={"Remove " + m.label + "?"} detail="This removes the connection from this workbench.">
        <div className="wc-actions">
          <button autoFocus onClick={() => remove(false)}>
            Cancel
          </button>
          <button className="wc-danger" onClick={() => run({ type: "forget", id })}>
            Remove
          </button>
        </div>
      </Row>
    );
  return (
    <div className="wc-row">
      <div className="wc-machine">
        <i className={"wc-dot " + status} />
        {m.kind === "window" ? <Monitor /> : <Server />}
        <div>
          <strong>
            {m.pinned && <Pin />}
            {m.label}
          </strong>
          <p>
            {statusLabel[status]} · {detail}
          </p>
        </div>
      </div>
      <div className="wc-actions">
        {status === "pending" ? (
          <button className="wc-action" onClick={() => run({ type: "forget", id })}>
            Cancel
          </button>
        ) : status === "online" ? (
          <button
            role="switch"
            aria-label={"Use " + m.label}
            aria-checked={true}
            onClick={() => run({ type: "pause", id })}
          />
        ) : (
          <button className="wc-action" onClick={() => run({ type: "reconnect", id })}>
            Reconnect
          </button>
        )}
        <div
          className="wc-more"
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) open(false);
          }}
          onKeyDown={(e) => {
            if (menu && e.key === "Escape") {
              e.preventDefault();
              open(false);
              more.current?.focus();
            }
          }}
        >
          <button
            ref={more}
            aria-expanded={menu}
            data-tip
            aria-label={"More actions for " + m.label}
            onClick={() => open(!menu)}
          >
            <Ellipsis />
          </button>
          {menu && (
            <div className="wc-options">
              <button
                autoFocus
                onClick={() => {
                  open(false);
                  void run({ type: "pin", id });
                }}
              >
                <Pin />
                {m.pinned ? "Unpin" : "Pin"}
              </button>
              {status === "online" && m.kind === "runtime" && (
                <button
                  onClick={() => {
                    open(false);
                    void run({ type: "reconnect", id });
                  }}
                >
                  <Server />
                  Reconnect
                </button>
              )}
              <button
                onClick={() => {
                  open(false);
                  remove(true);
                }}
              >
                <Trash2 />
                Remove environment…
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function Environments({ data, go, run, wide }: Context & { wide: boolean }) {
  const [map, show] = useState(wide);
  const add = () => go("Add environment");
  const access = () => go("Sharing & access");
  const row = (m: Machine) => <MachineRow key={m.id} m={m} run={run} />;
  const links = data.machines.filter((m) => m.kind === "window");
  const saved = data.machines.filter((m) => m.kind === "runtime");
  return (
    <>
      <section>
        <h2>This app</h2>
        <div className="wc-rows">
          <Row title="Local environment" detail={data.label + " · " + jobs(data.activity)}>
            <button className="wc-action" onClick={access}>
              Sharing &amp; access
            </button>
          </Row>
        </div>
      </section>
      <section>
        <h2>
          Environments
          {wide && (
            <span className="wc-segments" role="group" aria-label="Show environments as">
              <button aria-pressed={map} onClick={() => show(true)}>
                Map
              </button>
              <button aria-pressed={!map} onClick={() => show(false)}>
                List
              </button>
            </span>
          )}
          <button className="wc-add" onClick={add}>
            <Plus />
            Add environment
          </button>
        </h2>
        <div className="wc-rows">
          {map && wide ? (
            <EnvironmentMap data={data} details={row} access={access} add={add} />
          ) : saved.length ? (
            saved.map(row)
          ) : (
            <div className="wc-empty">
              <Unplug />
              <strong>No saved remote environments</strong>
              <p>Add a local W Code or T3 runtime to check its status.</p>
            </div>
          )}
        </div>
      </section>
      {(!wide || !map) && (
        <section>
          <h2>
            Linked environments
            <button className="wc-add" onClick={add}>
              <Plus />
              Link an environment
            </button>
          </h2>
          <div className="wc-rows">
            {links.length ? (
              links.map(row)
            ) : (
              <Row
                title="No linked environments"
                detail="Link another window on this desktop to see its active job count."
              />
            )}
          </div>
        </section>
      )}
    </>
  );
}

export function AddEnvironment({ data, go, run }: Context) {
  const connect = async (action: ConnectAction) => {
    if (await run(action)) go("Environments");
  };
  return (
    <>
      <section>
        <h2>Link an environment</h2>
        <div className="wc-rows">
          <Row
            title="This desktop session"
            detail={
              data.desktop
                ? "In another W Code Bun window, open W Connect → Sharing & access and turn on discovery. Approve only if both windows show the same code."
                : "Linking windows requires the bundled desktop app."
            }
          />
          {data.nearby.map((w) => (
            <Row key={w.id} title={w.label} detail="Requests read-only access to the active job count.">
              <button className="wc-primary" onClick={() => connect({ type: "request", id: w.id })}>
                Request access
              </button>
            </Row>
          ))}
        </div>
      </section>
      <section>
        <h2>Local runtime</h2>
        <div className="wc-rows">
          <Row
            title="W Code or T3 Code"
            detail={
              <>
                Only public environment status is checked. To allow an existing loopback runtime, set{" "}
                <code>WCB_CONNECT_PORTS</code> to its port before starting this app.
              </>
            }
          />
          {data.routes.map((id) => (
            <Row title={id} key={id} detail="Check the environment identity and save this address.">
              <button className="wc-primary" onClick={() => connect({ type: "add", id })}>
                Add
              </button>
            </Row>
          ))}
        </div>
      </section>
      <section>
        <h2>W Connect</h2>
        <div className="wc-rows">
          <Row
            title="Account environments"
            detail={
              data.account.phase === "ready"
                ? "Review registrations for " + data.account.name + "."
                : "Sign in to W Connect to see the environments on your account."
            }
          >
            <button className="wc-action" onClick={() => go("Account")}>
              Status
            </button>
          </Row>
        </div>
      </section>
    </>
  );
}

export function Sharing({ data, go, run }: Context) {
  const [name, edit] = useState<string>();
  const [expanded, expand] = useState(true);
  const [confirm, revoke] = useState(false);
  const authorized = data.clients.filter((c) => c.approved);
  const requests = data.clients.filter((c) => !c.approved);
  return (
    <>
      <section>
        {name === undefined ? (
          <h2>
            <Monitor />
            {data.label}
            {data.desktop && (
              <button data-tip aria-label="Rename" onClick={() => edit(data.label)}>
                <Pencil />
              </button>
            )}
          </h2>
        ) : (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (await run({ type: "rename", label: name })) edit(undefined);
            }}
          >
            <input
              autoFocus
              aria-label="Environment name"
              maxLength={80}
              value={name}
              onChange={(e) => edit(e.target.value)}
            />
            <button data-tip aria-label="Save name" disabled={!name.trim()}>
              <Check />
            </button>
            <button type="button" onClick={() => edit(undefined)}>
              Cancel
            </button>
          </form>
        )}
        <div className="wc-rows">
          <Row
            title="Discoverable on this desktop"
            detail={
              data.desktop
                ? "Other windows in this app session can request your active job count. Turning this off revokes their access."
                : "Window discovery requires the desktop app."
            }
          >
            <button
              role="switch"
              aria-label="Discoverable on this desktop"
              disabled={!data.desktop}
              aria-checked={data.visible}
              onClick={() => run({ type: "share", value: !data.visible })}
            />
          </Row>
          <Row title="Network access" detail="Limited to this machine.">
            <button role="switch" aria-label="Enable network access" disabled aria-checked={false} />
          </Row>
          <Row title="Tailscale HTTPS" detail="Requires a network-enabled runtime and Tailscale Serve.">
            <button role="switch" aria-label="Enable Tailscale HTTPS" disabled aria-checked={false} />
          </Row>
          <Row
            title="W Connect"
            detail={
              data.account.phase === "ready"
                ? "Signed in as " + data.account.name + " · Read only"
                : "Sign in to see your account. Managed tunnels are not available in this build."
            }
          >
            <button className="wc-action" onClick={() => go("Account")}>
              Status
            </button>
          </Row>
        </div>
      </section>
      <section>
        <h2>W Connect devices</h2>
        <div className="wc-rows">
          {requests.length ? (
            requests.map((c) => (
              <Row
                key={c.id}
                title={"Waiting for approval · " + c.confirmation}
                detail={c.label + ". Approve only if the other window shows this code."}
              >
                <div className="wc-actions">
                  <button className="wc-danger" onClick={() => run({ type: "deny", id: c.id })}>
                    Deny
                  </button>
                  <button className="wc-primary" onClick={() => run({ type: "approve", id: c.id })}>
                    Approve
                  </button>
                </div>
              </Row>
            ))
          ) : (
            <p className="wc-hint">No pending device requests.</p>
          )}
        </div>
      </section>
      <div className="wc-rows">
        <div className="wc-row">
          <button aria-expanded={expanded} onClick={() => expand(!expanded)}>
            {expanded ? <ChevronDown /> : <ChevronRight />}Authorized clients ({authorized.length})
          </button>
          <button className="wc-danger" disabled={!authorized.length} onClick={() => revoke(!confirm)}>
            Revoke others
          </button>
        </div>
        {confirm && authorized.length > 0 && (
          <Row title="Revoke all other clients?" detail="Each window will need approval to reconnect.">
            <div className="wc-actions">
              <button autoFocus onClick={() => revoke(false)}>
                Cancel
              </button>
              <button
                className="wc-danger"
                onClick={() => {
                  revoke(false);
                  void run({ type: "revokeOthers" });
                }}
              >
                Revoke all
              </button>
            </div>
          </Row>
        )}
        {expanded &&
          (authorized.length ? (
            authorized.map((c) => (
              <Row
                key={c.id}
                title={c.label}
                detail={"Connected · " + c.confirmation + " · Active job count only"}
              >
                <button className="wc-action" onClick={() => run({ type: "revoke", id: c.id })}>
                  Revoke
                </button>
              </Row>
            ))
          ) : (
            <p className="wc-hint">No other clients are connected.</p>
          ))}
      </div>
    </>
  );
}

export function Account({ go, data, run }: Context) {
  const { account, signIn } = data;
  const profile = signIn?.profile;
  const changed = () => void run({ type: "refresh" });
  const computer = (
    <section>
      <h2>This computer</h2>
      <div className="wc-rows">
        <Row title="Local connections" detail="Manage requests and revoke access to this window.">
          <button className="wc-action" onClick={() => go("Sharing & access")}>
            Manage
          </button>
        </Row>
      </div>
    </section>
  );
  const identity = account.phase !== "signedOut" && (
    <section>
      <h2>
        <Cloud />W Connect account
      </h2>
      <div className="wc-rows">
        <Row
          title={profile?.name ?? (account.phase === "ready" ? account.name : "W Connect account")}
          detail={
            (profile?.email && profile.email !== profile.name ? profile.email + " · " : "") +
            "Read-only account access"
          }
        >
          <ConnectAccount onChange={changed} />
        </Row>
        {account.phase === "loading" && (
          <p className="wc-hint" role="status">
            Loading your W Connect account…
          </p>
        )}
        {account.phase === "error" && (
          <Row
            title="Could not load W Connect environments"
            detail="Check your connection and try again. If your session ended, sign out and sign in again."
          >
            <button className="wc-action" onClick={() => run({ type: "refresh" })}>
              Try again
            </button>
          </Row>
        )}
      </div>
    </section>
  );
  if (account.phase === "ready")
    return (
      <>
        {identity}
        <section>
          <h2>Registered environments</h2>
          <div className="wc-rows">
            <p className="wc-hint">
              Managed tunnels in use · {account.registrations.filter((r) => r.managed).length}
            </p>
            {account.registrations.length ? (
              account.registrations.map((item, i) => (
                <Row
                  key={i}
                  title={item.label}
                  detail={
                    "Linked " +
                    new Date(item.linkedAt).toLocaleDateString(undefined, { dateStyle: "medium" }) +
                    " · " +
                    (item.managed ? "Managed tunnel" : "Activity publishing only")
                  }
                />
              ))
            ) : (
              <Row
                title="No W Connect environments"
                detail="Link an environment from its local settings to make it available through W Connect."
              />
            )}
          </div>
        </section>
        <section>
          <h2>Machine requests</h2>
          <div className="wc-rows">
            {account.requests.length ? (
              account.requests.map((item, i) => (
                <Row
                  key={i}
                  title={item.label}
                  detail={item.approved ? "Waiting for connection" : "Pending"}
                />
              ))
            ) : (
              <p className="wc-hint">No machines are waiting to join.</p>
            )}
          </div>
        </section>
        <section>
          <h2>Mobile clients</h2>
          <div className="wc-rows">
            {account.devices.length ? (
              account.devices.map((item, i) => (
                <Row
                  key={i}
                  title={item.label + " · " + item.platform}
                  detail={`Push notifications ${item.push ? "on" : "off"} · Live Activities ${item.live ? "on" : "off"}`}
                />
              ))
            ) : (
              <p className="wc-hint">No mobile devices are registered for notifications.</p>
            )}
          </div>
        </section>
        {computer}
      </>
    );
  if (identity)
    return (
      <>
        {identity}
        {computer}
      </>
    );
  return (
    <>
      <section>
        <h2>
          <Cloud />W Connect
        </h2>
        <div className="wc-rows">
          <Row
            title="Signed out"
            detail={
              signIn
                ? "Sign in to see the environments and mobile clients registered to your W Connect account. Local links work without an account."
                : "This window cannot sign in to W Connect. Local links work without an account."
            }
          >
            <ConnectAccount onChange={changed} />
          </Row>
        </div>
      </section>
      {computer}
    </>
  );
}
