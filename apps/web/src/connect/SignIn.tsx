import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { LogOut, UserRound, X } from "@w-code/icons";
import { call } from "../app/api";
import { ActionMenu } from "../ui/popover";
import type { ConnectSnapshot, Profile } from "@w-code/connect/types";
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
  fg: "--fg",
  muted: "--muted",
  input: "--raised",
  edge: "--edge",
  button: "--button",
  negative: "--negative",
};

function AccountDialog({
  frame,
  manage,
  onClose,
  onChange,
}: {
  frame: string;
  manage: boolean;
  onClose: () => void;
  onChange: () => void;
}) {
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
      <button className="wc-account-close" data-tip aria-label="Close" onClick={onClose}>
        <X />
      </button>
      <iframe ref={view} aria-label={title} src={src} referrerPolicy="no-referrer" />
    </dialog>
  );
}

function Avatar({ profile }: { profile: Profile }) {
  const [broken, setBroken] = useState(false);
  const initials = profile.name
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word[0])
    .join("")
    .toUpperCase();
  return (
    <span className="wc-avatar" aria-hidden>
      {profile.picture && !broken ? (
        <img src={profile.picture} alt="" referrerPolicy="no-referrer" onError={() => setBroken(true)} />
      ) : (
        initials
      )}
    </span>
  );
}

/**
 * "Sign in to W Connect", or the account's avatar and menu once signed in.
 * Renders nothing where the host has no account service, such as a custom frontend.
 */
export function ConnectAccount({ label = false, onChange }: { label?: boolean; onChange?: () => void }) {
  const signIn = useSyncExternalStore(subscribe, () => current);
  const [dialog, show] = useState<"signIn" | "manage">();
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
          aria-label={"W Connect account — " + profile.name}
          aria-haspopup="menu"
          aria-expanded={menu}
          data-tip={label ? undefined : profile.name}
          onClick={() => open(!menu)}
        >
          <Avatar profile={profile} />
          {label && <span className="clip">{profile.name}</span>}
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
          onClose={() => open(false)}
          items={[
            {
              label: profile.name,
              hint: profile.email !== profile.name ? profile.email : undefined,
              disabled: true,
            },
            {
              label: "Manage account",
              icon: <UserRound />,
              action: () => show("manage"),
              separatorBefore: true,
            },
            { label: "Sign out", icon: <LogOut />, action: () => void change("signOut") },
          ]}
        />
      )}
      {dialog && (
        <AccountDialog
          frame={frame}
          manage={dialog === "manage"}
          onClose={() => show(undefined)}
          onChange={() => void change("refresh")}
        />
      )}
    </>
  );
}
