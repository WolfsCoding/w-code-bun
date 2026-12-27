import { useEffect, useState } from "react";
import { renderSVG } from "uqr";
import type { CliCommandState, Info, Methods } from "@w-code/contracts";
import { call } from "../app/api";
import { t } from "../i18n";
import { usePolicy } from "../policy/Managed";
import { Modal, DialogActions, DialogButton } from "../ui/dialogs";
import { Popover } from "../ui/popover";
import { AboutVersion } from "./AboutVersion";
import { Group, Row } from "./Controls";
import { Licenses } from "./Licenses";
import "./about.css";

// Platform marks from T3 Code's Icons.tsx.
const AppleIcon = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701" />
  </svg>
);

const AndroidIcon = () => (
  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path
      d="m8 3-1-2m9 2 1-2"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
    />
    <path
      fillRule="evenodd"
      d="M5 10a7 7 0 0 1 14 0H5Zm4-4a.8.8 0 1 0 0 1.6A.8.8 0 0 0 9 6Zm6 0a.8.8 0 1 0 0 1.6A.8.8 0 0 0 15 6Z"
    />
    <path d="M5 11h14v7a2 2 0 0 1-2 2v2a1.5 1.5 0 0 1-3 0v-2h-4v2a1.5 1.5 0 0 1-3 0v-2a2 2 0 0 1-2-2v-7Z" />
    <rect x="1" y="11" width="3" height="8" rx="1.5" />
    <rect x="20" y="11" width="3" height="8" rx="1.5" />
  </svg>
);

function CliCommand() {
  const [state, setState] = useState<CliCommandState>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);
  async function run(action: Parameters<Methods["cliCommand"]>[0]) {
    setBusy(true);
    setError("");
    try {
      setState(await call("cliCommand", action));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void run("status");
  }, []);
  const path = state?.installedPath;
  const description = !state
    ? t("Checking…")
    : state.shadowedBy
      ? t("Another w-code at {path} runs first in a new terminal. Remove it to use W Code’s.", {
          path: state.shadowedBy,
        })
      : !path
        ? t("Run W Code’s CLI as `w-code` from any terminal.")
        : state.onPath
          ? t("Installed at {path}. Open a new terminal to use it.", { path })
          : state.added
            ? t("Installed at {path} and added to PATH in {file}. Open a new terminal to use it.", {
                path,
                file: state.pathSetup!,
              })
            : t("Installed at {path}, which is not on your PATH yet.", { path });
  return (
    <Row
      id="cli-command"
      title={t("w-code command")}
      description={error ? <span role="alert">{error}</span> : description}
    >
      {state?.pathSetup && !state.added && (
        <button className="pref-action" disabled={busy} onClick={() => run("addToPath")}>
          {t("Add to PATH")}
        </button>
      )}
      <button
        className="pref-action"
        disabled={busy || (!path && !!state?.shadowedBy)}
        onClick={() => run(!state ? "status" : path ? "remove" : "install")}
      >
        {!state && error ? t("Retry") : path ? t("Remove") : t("Install")}
      </button>
    </Row>
  );
}

// Only the packaged frontend substitutes the store URLs. Hot reload runs without a Node process.
const stores = [
  {
    name: "App Store",
    label: "iPhone and iPad",
    Icon: AppleIcon,
    url: import.meta.hot ? "" : process.env.WCB_APP_STORE_URL,
  },
  {
    name: "Google Play",
    label: "Android",
    Icon: AndroidIcon,
    url: import.meta.hot ? "" : process.env.WCB_GOOGLE_PLAY_URL,
  },
];

function MobileApp({ connect }: { connect?: () => void }) {
  const [open, show] = useState<{ anchor: HTMLElement; store: (typeof stores)[number] }>();
  const store = open?.store;
  const [guide, showGuide] = useState<(typeof stores)[number]>();
  const [address, setAddress] = useState<string>();
  useEffect(() => {
    if (!open || open.store.url || !connect) return;
    let active = true;
    // A public pairing page needs a separate code. Never create a credential on a store click.
    call("access", { type: "snapshot" }).then(
      ({ endpoints }) => {
        const endpoint = endpoints.find(({ kind }) => kind === "https" || kind === "tailnet");
        if (active && endpoint) setAddress(endpoint.url + "/pair");
      },
      () => {},
    );
    return () => {
      active = false;
    };
  }, [open, !!connect]);
  const steps = t(
    "In W Code on your computer, open Settings → Sharing & access. Enable a network you trust and choose Create link. Scan the pairing code with W Code on your phone.",
  );
  const link = store?.url || address || steps;
  return (
    <Row
      id="mobile-app"
      title={t("Mobile app")}
      description={t("Connect to your server from your phone or tablet.")}
    >
      {stores.map((item) => (
        <button
          key={item.name}
          className="pref-action"
          aria-haspopup="dialog"
          aria-expanded={store === item}
          onClick={(e) => {
            setAddress(undefined);
            show(store === item ? undefined : { anchor: e.currentTarget, store: item });
          }}
        >
          <item.Icon />
          {t(item.label)}
        </button>
      ))}
      {open && store && (
        <Popover
          className="about-store"
          anchor={open.anchor}
          align="end"
          label={store.name}
          onClose={() => show(undefined)}
        >
          <strong>{store.name}</strong>
          {!store.url && (
            <p>
              {address
                ? t("Scan to open W Code in your browser. Create a pairing link to get a code.")
                : t("W Code isn’t published here yet. Scan for mobile setup instructions.")}
            </p>
          )}
          {store.url && <p>{t("Scan with your phone camera.")}</p>}
          <img
            width="140"
            height="140"
            alt={store.url ? t("{store} link", { store: store.name }) : t("Mobile setup guide")}
            src={"data:image/svg+xml," + encodeURIComponent(renderSVG(link, { border: 1, ecc: "M" }))}
          />
          {store.url ? (
            <a className="pref-action" href={store.url} target="_blank" rel="noopener noreferrer">
              {t("Open {store}", { store: store.name })}
            </a>
          ) : (
            <button
              className="pref-action"
              onClick={() => {
                showGuide(store);
                show(undefined);
              }}
            >
              {t("Open setup guide")}
            </button>
          )}
          {!store.url && connect && (
            <button className="pref-action" onClick={connect}>
              {t("Sharing & access")}
            </button>
          )}
        </Popover>
      )}
      {guide && (
        <Modal className="wc-confirm" label={t("Mobile setup guide")} close={() => showGuide(undefined)}>
          <div className="wc-confirm-copy">
            <h2>{t(guide.label)}</h2>
            <p>
              {t(
                "Use a browser on your phone to open the pairing link, or build W Code’s mobile app from source.",
              )}
            </p>
            <p>
              {guide.name === "App Store"
                ? t(
                    "For iPhone or iPad, use a Mac with Xcode. From apps/mobile, run bunx expo prebuild and then bunx expo run:ios.",
                  )
                : t(
                    "For Android, install Android Studio. From apps/mobile, run bunx expo prebuild and then bunx expo run:android.",
                  )}
            </p>
            <p>{steps}</p>
          </div>
          <DialogActions>
            <DialogButton onClick={() => showGuide(undefined)}>{t("Close")}</DialogButton>
            {connect && (
              <DialogButton variant="primary" onClick={connect}>
                {t("Sharing & access")}
              </DialogButton>
            )}
          </DialogActions>
        </Modal>
      )}
    </Row>
  );
}

export type LegalPage = "Privacy policy" | "Open source licenses";
type Props = {
  info: Info;
  legal?: LegalPage;
  showLegal: (page: LegalPage) => void;
  openSetup: () => void;
  connect: () => void;
};

export function About({ info, legal, showLegal, openSetup, connect }: Props) {
  const policy = usePolicy();
  const telemetry = policy?.settings.telemetryTier;
  const off = info.telemetry?.locked || (telemetry?.locked && telemetry.value === "off");
  if (legal === "Open source licenses") return <Licenses />;
  if (legal === "Privacy policy")
    return (
      <Group title={t("Privacy policy")}>
        <Row
          id="privacy-local"
          title={t("Your workspace")}
          description={t(
            "W Code stores project settings, conversations and diagnostic records on the computer running your server. Paired devices can access files and run commands if you grant those permissions. You can revoke access under Sharing & access.",
          )}
        />
        <Row
          id="privacy-services"
          title={t("External services")}
          description={t(
            "Your agents and integrations send requests to the providers you choose. These requests may include prompts, attachments, source code and tool output. Each provider handles that data under its own policy.",
          )}
        />
        <Row
          id="privacy-usage"
          title={t("Usage data")}
          description={t(
            "Telemetry is off by default. Minimal records the provider for each turn. Full adds the model, duration, outcome and error details. W Code keeps session counts in memory and sends events only to a configured HTTPS destination. You can change telemetry in General.",
          )}
        />
        <Row
          id="privacy-destination"
          title={t("Telemetry destination")}
          description={
            off
              ? t("Telemetry is disabled on this computer.")
              : (info.telemetry?.destination ?? t("No destination configured."))
          }
        />
      </Group>
    );
  return (
    <>
      <Group title={t("App")}>
        {policy && (
          <Row
            id="organization"
            title={t("Organization")}
            description={t(
              "This environment is managed by {organization}. Some settings and features follow its policy.",
              { organization: policy.organization },
            )}
          >
            {policy.supportUrl && (
              <a
                className="pref-action"
                href={policy.supportUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                {t("Get help")}
              </a>
            )}
          </Row>
        )}
        <AboutVersion info={info} />
        {info.cliCommand && <CliCommand />}
        <MobileApp connect={info.remote && !info.remote.device ? connect : undefined} />
        {!info.remote?.device && (
          <Row
            id="setup"
            title={t("Welcome page")}
            description={t("See your agents, import projects, and set up your phone.")}
          >
            <button className="pref-action" onClick={openSetup}>
              {t("Open")}
            </button>
          </Row>
        )}
      </Group>
      <Group title={t("Legal")}>
        <Row
          id="privacy-policy"
          title={t("Privacy policy")}
          description={
            off
              ? t("How we handle your data. Telemetry is disabled on this computer.")
              : t("How we handle your data, including optional product usage data.")
          }
        >
          <button className="pref-action" onClick={() => showLegal("Privacy policy")}>
            {t("View policy")}
          </button>
        </Row>
        <Row
          id="licenses"
          title={t("Open source licenses")}
          description={t("Notices for dependencies, assets, and optional tools used by W Code.")}
        >
          <button className="pref-action" onClick={() => showLegal("Open source licenses")}>
            {t("View licenses")}
          </button>
        </Row>
      </Group>
    </>
  );
}
