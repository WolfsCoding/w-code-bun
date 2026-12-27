// Adapted from T3 Code's components/clerk profile pages. See licenses/t3code.txt.
import { useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { MonitorSmartphone, RefreshCw, Server, Smartphone, type Icon } from "@w-code/icons";
import type { AccountView } from "@w-code/connect/types";
import { accountPages, type AccountPage } from "../../connect/accountPages";

type Listings = Extract<AccountView, { phase: "ready" }>;
type Load = (page: AccountPage) => Promise<AccountView>;

function dateTime(value: string) {
  return new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function Row({ icon: Icon, title, children }: { icon: Icon; title?: string; children: ReactNode }) {
  return (
    <li>
      <span className="device-icon">
        <Icon size={16} />
      </span>
      <div className="device-info">
        {title && <h3 dir="auto">{title}</h3>}
        {children}
      </div>
    </li>
  );
}

function MobileClients({ devices }: Listings) {
  if (!devices.length)
    return (
      <div className="empty">
        <Smartphone />
        <h3>No mobile clients</h3>
        <p>No mobile devices are registered for notifications.</p>
      </div>
    );
  return (
    <ul>
      {devices.map((device, i) => (
        <Row key={i} icon={Smartphone}>
          <div className="device-meta">
            <div>
              <h3 dir="auto">{device.label}</h3>
              <p>
                {device.platform}
                {device.platform === "iOS" && device.iosMajorVersion ? " " + device.iosMajorVersion : ""}
                {device.appVersion && " · W Code " + device.appVersion}
              </p>
            </div>
            <small>
              {device.updatedAt ? "Updated " + dateTime(device.updatedAt) : "Update time unavailable"}
            </small>
          </div>
          <div className="statuses">
            <span data-enabled={device.push}>Push notifications: {device.push ? "On" : "Off"}</span>
            <span data-enabled={device.live}>Live Activities: {device.live ? "On" : "Off"}</span>
          </div>
          <p className="notification-detail">
            {!device.push
              ? "Push notifications are disabled on this device."
              : !device.alerts
                ? "Push notifications are enabled on this device."
                : device.alerts.length
                  ? "Alerts enabled for " + device.alerts.join(", ") + "."
                  : "Push notifications are enabled, but no alert types are selected."}
          </p>
        </Row>
      ))}
    </ul>
  );
}

function TunnelUsageMeter({ registrations, tunnelLimit: limit }: Listings) {
  const used = registrations.filter((item) => item.managed).length;
  if (limit === undefined) return <p>Managed tunnels in use · {used}</p>;
  return (
    <div className="tunnel-usage" data-full={used >= limit}>
      {used} of {limit} tunnels in use
      {limit > 0 && (
        <div
          role="meter"
          aria-label="W Connect tunnels in use"
          aria-valuemin={0}
          aria-valuemax={limit}
          aria-valuenow={Math.min(used, limit)}
        >
          {limit <= 10 ? (
            Array.from({ length: limit }, (_, index) => <span key={index} data-used={index < used} />)
          ) : (
            <span>
              <span data-used style={{ width: Math.min(100, (used / limit) * 100) + "%" }} />
            </span>
          )}
        </div>
      )}
    </div>
  );
}

function Environments(data: Listings) {
  const { requests, registrations } = data;
  return (
    <>
      {requests.length > 0 && (
        <section className="host-requests">
          <h3>Machines waiting to join</h3>
          <ul>
            {requests.map((request, i) => (
              <Row key={i} title={request.label} icon={MonitorSmartphone}>
                {request.reported && <p>Reported by machine · {request.reported}</p>}
                {request.createdAt && <p>Requested {dateTime(request.createdAt)}</p>}
                <p>{request.approved ? "Waiting for connection" : "Pending machine request"}</p>
              </Row>
            ))}
          </ul>
        </section>
      )}
      <TunnelUsageMeter {...data} />
      {registrations.length ? (
        <ul>
          {registrations.map((item, i) => (
            <Row key={i} title={item.label} icon={Server}>
              <p>
                Linked {new Date(item.linkedAt).toLocaleDateString(undefined, { dateStyle: "medium" })}
                {" · "}
                {item.managed ? "Managed tunnel" : "Activity publishing only"}
              </p>
            </Row>
          ))}
        </ul>
      ) : (
        <div className="empty">
          <Server />
          <h3>No W Connect environments</h3>
          <p>Link an environment from its local settings to make it available through W Connect.</p>
        </div>
      )}
    </>
  );
}

const pages = {
  "mobile-clients": {
    description: "Mobile devices that get notifications from your environments.",
    subject: "mobile clients",
    Content: MobileClients,
  },
  "w-connect": {
    description:
      "Environments registered to your account. Connections on this device are managed in Settings.",
    subject: "W Connect environments",
    Content: Environments,
  },
};

function ProfilePage({ page, load }: { page: (typeof accountPages)[number]; load: Load }) {
  const [data, setData] = useState<AccountView>({ phase: "loading" });
  const [pending, setPending] = useState(true);
  const { description, subject, Content } = pages[page.url];
  useEffect(() => {
    if (!pending) return;
    let active = true;
    load(page.url)
      .then(
        (result) => {
          if (active) setData(result);
        },
        () => {
          if (active) setData({ phase: "error" });
        },
      )
      .finally(() => {
        if (active) setPending(false);
      });
    return () => {
      active = false;
    };
  }, [pending, load, page.url]);
  return (
    <section className="account-page" aria-busy={pending}>
      <header>
        <div>
          <h2>{page.label}</h2>
          <p>{description}</p>
        </div>
        <button disabled={pending} onClick={() => setPending(true)}>
          <RefreshCw size={14} /> {data.phase === "error" ? "Try again" : "Refresh"}
        </button>
      </header>
      {data.phase === "loading" && <p role="status">Loading {subject}…</p>}
      {data.phase === "error" && (
        <p role="alert">Could not load {subject}. Check your connection and try again.</p>
      )}
      {data.phase === "signedOut" && <p role="alert">Your session ended. Sign in again to continue.</p>}
      {data.phase === "ready" && <Content {...data} />}
    </section>
  );
}

// Clerk supplies separate mount points for navigation icons and page bodies.
function content(node: ReactNode) {
  const roots = new WeakMap<HTMLDivElement, ReturnType<typeof createRoot>>();
  return {
    mount(element: HTMLDivElement) {
      const root = createRoot(element);
      roots.set(element, root);
      root.render(node);
    },
    unmount(element?: HTMLDivElement) {
      if (element) roots.get(element)?.unmount();
    },
  };
}

export function profilePages(load: Load) {
  return accountPages.map((page) => {
    const icon = content(<page.Icon size={16} />);
    return {
      label: page.label,
      url: page.url,
      mountIcon: icon.mount,
      unmountIcon: icon.unmount,
      ...content(<ProfilePage page={page} load={load} />),
    };
  });
}
