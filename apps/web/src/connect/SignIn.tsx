import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { LogOut, Settings, UserRound, X } from "@w-code/icons";
import { call } from "../app/api";
import { ActionMenu } from "../ui/popover";
import type { ConnectSnapshot, Profile } from "@w-code/connect/types";
import { accountPages, type AccountPage } from "./accountPages";
import { ConnectIcon } from "./ConnectIcon";
import "./connect.css";

type SignIn = ConnectSnapshot["signIn"];
let current: SignIn;
const listeners = new Set<() => void>();
/** Every W Connect snapshot passes through here, so the sidebar and the panel agree. */
export function setSignIn(next: SignIn) {
  if (JSON.stringify(next) === JSON.stringify(current)) return;
  current = next;
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
async function load(type: "snapshot" | "refresh" | "signOut") {
  setSignIn((await call("connect", { type })).signIn);
}

const themeTokens = {
  bg: "--menu",
  background: "--bg",
  glass: "--glass-opacity",
  fg: "--fg",
  muted: "--muted",
  input: "--raised",
  edge: "--edge",
  button: "--button",
  accent: "--blue",
  positive: "--positive",
  negative: "--negative",
};

type Dialog = "signIn" | "profile" | AccountPage;

function AccountDialog({
  frame,
  page,
  onClose,
  onChange,
}: {
  frame: string;
  page: Dialog;
  onClose: () => void;
  onChange: () => void;
}) {
  const manage = page !== "signIn";
  const dialog = useRef<HTMLDialogElement>(null);
  const view = useRef<HTMLIFrameElement>(null);
  const [src] = useState(() => {
    const style = getComputedStyle(document.querySelector(".workbench") ?? document.body);
    const theme: Record<string, string> = { scheme: style.colorScheme };
    for (const [name, token] of Object.entries(themeTokens))
      theme[name] = style.getPropertyValue(token).trim();
    const url = new URL(frame);
    url.search = new URLSearchParams({
      mode: manage ? "profile" : "signIn",
      ...(manage && page !== "profile" ? { page } : {}),
      theme: JSON.stringify(theme),
    }).toString();
    return url.href;
  });
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    function receive(event: MessageEvent) {
      const data = event.data;
      if (
        event.origin !== new URL(frame).origin ||
        event.source !== view.current?.contentWindow ||
        data?.type !== "wc-account"
      )
        return;
      if (typeof data.height === "number" && !manage) view.current!.style.height = data.height + "px";
      if (data.close) onClose();
      if (typeof data.signedIn === "boolean") {
        onChange();
        // Profile edits keep the panel open. A new or ended session closes it.
        if (data.signedIn !== manage) onClose();
      }
    }
    window.addEventListener("message", receive);
    return () => {
      window.removeEventListener("message", receive);
      node.close();
    };
  }, []);
  const title = manage ? "W Connect account" : "Sign in to W Connect";
  return (
    <dialog
      ref={dialog}
      className={"wc-account-dialog" + (manage ? " manage" : "")}
      aria-label={title}
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {!manage && (
        <button className="wc-account-close" data-tip aria-label="Close" onClick={onClose}>
          <X />
        </button>
      )}
      <iframe ref={view} aria-label={title} src={src} referrerPolicy="no-referrer" />
    </dialog>
  );
}

function Avatar({ picture }: Pick<Profile, "picture">) {
  const [broken, setBroken] = useState<string>();
  return (
    <span className="wc-avatar" aria-hidden>
      {picture && picture !== broken ? (
        <img src={picture} alt="" referrerPolicy="no-referrer" onError={() => setBroken(picture)} />
      ) : (
        <UserRound />
      )}
    </span>
  );
}

/**
 * "Sign in to W Connect", or the account's avatar and menu once signed in.
 * Renders nothing where the host has no account service, such as a custom frontend.
 */
export function ConnectAccount({ onChange }: { onChange?: () => void }) {
  const signIn = useSyncExternalStore(subscribe, () => current);
  const [dialog, show] = useState<"signIn" | "profile">();
  const [menu, open] = useState(false);
  const [failure, fail] = useState<string>();
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const refresh = () => void load("snapshot").catch(() => {});
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, []);
  if (!signIn) return null;
  const { profile, frame } = signIn;
  async function change(type: "refresh" | "signOut") {
    fail(undefined);
    await load(type).catch(async (error: Error) => {
      if (type !== "signOut") return;
      fail(error.message || "Could not sign out.");
      await load("snapshot").catch(() => {});
    });
    onChange?.();
  }
  return (
    <>
      {profile ? (
        <button
          ref={button}
          className="wc-account-button"
          aria-label="W Connect account"
          aria-haspopup="menu"
          aria-expanded={menu}
          onClick={() => open(!menu)}
        >
          <Avatar picture={profile.picture} />
        </button>
      ) : (
        <button className="wc-account-button sign-in" onClick={() => show("signIn")}>
          <ConnectIcon />
          <span className="clip">Sign in to W Connect</span>
        </button>
      )}
      {failure && (
        <div className="wc-account-error" role="alert">
          {failure}
        </div>
      )}
      {menu && profile && button.current && (
        <ActionMenu
          anchor={button.current}
          side="top"
          label="W Connect account"
          className="wc-account-menu"
          onClose={() => open(false)}
          header={
            <div className="wc-account-heading">
              <Avatar picture={profile.picture} />
              <div className="wc-account-identity">
                <span className="clip" dir="auto">
                  {profile.name}
                </span>
                {profile.email && profile.email !== profile.name && (
                  <span className="clip" dir="ltr">
                    {profile.email}
                  </span>
                )}
              </div>
            </div>
          }
          footer={
            <div className="wc-account-footer">
              Secured by <span>Clerk</span>
            </div>
          }
          items={[
            {
              label: "Manage account",
              icon: <Settings />,
              action: () => show("profile"),
            },
            { label: "Sign out", icon: <LogOut />, action: () => void change("signOut") },
          ]}
        />
      )}
      {dialog && (
        <AccountDialog
          frame={frame}
          page={dialog}
          onClose={() => show(undefined)}
          onChange={() => void change("refresh")}
        />
      )}
    </>
  );
}

/** Open a specific page from the corresponding section of the W Connect panel. */
export function AccountPageLink({
  page,
  signIn,
  onChange,
}: {
  page: AccountPage;
  signIn: SignIn;
  onChange: () => void;
}) {
  const [open, show] = useState(false);
  if (!signIn?.profile) return null;
  return (
    <>
      <button
        className="wc-add"
        aria-label={"View in account — " + accountPages.find((item) => item.url === page)?.label}
        onClick={() => show(true)}
      >
        View in account
      </button>
      {open && (
        <AccountDialog
          frame={signIn.frame}
          page={page}
          onClose={() => show(false)}
          onChange={onChange}
        />
      )}
    </>
  );
}
