import { useEffect, useState, type ReactNode } from "react";
import { Check, Copy, X } from "@w-code/icons";
import {
  clientPermissions,
  readScopes,
  standardScopes,
  type ClientScope,
  type PairingCode,
  type PairingLink,
} from "@w-code/remote/types";
import { linkKinds } from "../connect/Access";
import { pairingLinks } from "@w-code/remote/pairingLinks";
import { Checkbox } from "../ui/Checkbox";
import { Button } from "../ui/Button";
import { DialogActions, DialogButton, Modal } from "../ui/dialogs";
import { Select } from "../ui/Select";
import { TextField } from "../ui/TextField";
import { grants, type Environment, type Sharing } from "./useSharing";

export function AccessDialog({
  title,
  description,
  close,
  sharing,
  children,
  actions,
}: {
  title: string;
  description?: string;
  close: () => void;
  sharing: Sharing;
  children: ReactNode;
  actions?: ReactNode;
}) {
  const done = () => {
    if (!sharing.busy) {
      sharing.clear();
      close();
    }
  };
  return (
    <Modal label={title} className="access-dialog" close={done}>
      <header>
        <h2>{title}</h2>
        <Button size="icon-xs" variant="ghost" aria-label="Close" disabled={sharing.busy} onClick={done}>
          <X />
        </Button>
      </header>
      {description && <p>{description}</p>}
      <div className="scroll access-body" inert={sharing.busy}>
        {children}
      </div>
      {sharing.error && <p role="alert">{sharing.error}</p>}
      {actions && <DialogActions busy={sharing.busy}>{actions}</DialogActions>}
    </Modal>
  );
}

export function CopyValue({ value, label = "Copy" }: { value: string; label?: string }) {
  const [status, set] = useState<"done" | "failed">();
  useEffect(() => {
    set(undefined);
  }, [value]);
  useEffect(() => {
    if (status !== "done") return;
    const timer = setTimeout(() => set(undefined), 1800);
    return () => clearTimeout(timer);
  }, [status]);
  return (
    <>
      <Button
        variant="outline"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value);
            set("done");
          } catch {
            set("failed");
          }
        }}
      >
        {status === "done" ? (
          <>
            <Check />
            Copied
          </>
        ) : (
          <>
            <Copy />
            {label}
          </>
        )}
      </Button>
      {status === "failed" && (
        <TextField
          aria-label="Copy manually"
          readOnly
          autoFocus
          value={value}
          onFocus={(e) => e.target.select()}
        />
      )}
    </>
  );
}

export function Scopes({ scopes }: { scopes: ClientScope[] }) {
  return (
    <details className="access-scopes">
      <summary>
        {scopes.length} {scopes.length === 1 ? "scope" : "scopes"}
      </summary>
      {scopes.map((scope) => (
        <p key={scope}>{clientPermissions[scope]?.[0] ?? scope}</p>
      ))}
    </details>
  );
}
export function CreateLink({
  env,
  sharing,
  close,
  created,
}: {
  env: Environment;
  sharing: Sharing;
  close: () => void;
  created: (code: PairingCode) => void;
}) {
  const [label, setLabel] = useState("");
  const options = grants(env.access!);
  const [picked, pick] = useState(options);
  const scopes = options.filter((scope) => picked.includes(scope));
  const submit = async () => {
    if (!scopes.length || sharing.busy) return;
    let code: PairingCode | undefined;
    if (
      (await sharing.run(async () => {
        code = await sharing.create(env.id, { type: "code", label: label.trim(), scopes });
      })) &&
      code
    )
      created(code);
  };
  return (
    <AccessDialog
      title="Create pairing link"
      description="Generate a one-time link that another device can use to pair with this backend as an authorized client."
      sharing={sharing}
      close={close}
      actions={
        <>
          <DialogButton disabled={sharing.busy} onClick={close}>
            Cancel
          </DialogButton>
          <DialogButton variant="primary" disabled={sharing.busy || !scopes.length} onClick={submit}>
            {sharing.busy ? "Creating…" : "Create link"}
          </DialogButton>
        </>
      }
    >
      <label>
        Client label (optional)
        <TextField
          data-initial-focus
          value={label}
          maxLength={80}
          onChange={(e) => setLabel(e.target.value)}
          placeholder="e.g. Living room iPad"
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) void submit();
          }}
        />
      </label>
      <div className="access-line">
        <div>
          Permissions<p>Limit what the paired client can do.</p>
        </div>
        <Button size="xs" variant="outline" onClick={() => pick(readScopes)}>
          Read only
        </Button>
        <Button size="xs" variant="outline" onClick={() => pick(standardScopes)}>
          Standard
        </Button>
      </div>
      <div className="pref-group">
        {options.map((scope) => {
          const [title, detail] = clientPermissions[scope];
          return (
            <label className="access-option" key={scope}>
              <Checkbox
                aria-label={title}
                checked={scopes.includes(scope)}
                onChange={(e) =>
                  pick(e.target.checked ? [...scopes, scope] : scopes.filter((s) => s !== scope))
                }
              />
              <span>
                {title}
                <small>{detail}</small>
              </span>
            </label>
          );
        })}
      </div>
      {!scopes.length ? (
        <p role="alert">Select at least one permission.</p>
      ) : (
        scopes.includes("manageAccess") && (
          <p>This client can create or revoke access for other devices.</p>
        )
      )}
    </AccessDialog>
  );
}

export function Countdown({ expires }: { expires: number }) {
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const left = Math.max(0, Math.ceil((expires - now) / 1000));
  return (
    <span>
      {left ? Math.floor(left / 60) + ":" + String(left % 60).padStart(2, "0") + " left" : "Expired"}
    </span>
  );
}

export function LinkDetails({
  link,
  code,
  revoke,
  env,
}: {
  link: PairingLink;
  code?: PairingCode;
  revoke?: () => void;
  env: Environment;
}) {
  const [address, choose] = useState("");
  const [shown, show] = useState(true);
  const links = code && env.access ? pairingLinks(code.code, env.access) : [];
  const endpoint = links.find((item) => item.url === address) ?? links[0];
  return (
    <>
      <div className="access-line">
        <div>
          <h3>{link.label || "Pairing link"}</h3>
          <p>
            Created {new Date(link.created).toLocaleString("en-US")} · <Countdown expires={link.expires} />
          </p>
          {link.scopes && <Scopes scopes={link.scopes} />}
        </div>
        {code && !shown && (
          <Button variant="outline" onClick={() => show(true)}>
            Share
          </Button>
        )}
        {revoke && (
          <Button variant="danger" onClick={revoke}>
            Revoke
          </Button>
        )}
      </div>
      {!code ? (
        <p>Create a new link to share from this client.</p>
      ) : (
        shown && (
          <>
            {links.length > 1 && (
              <label>
                Reach this machine via
                <Select
                  label="Endpoint the pairing QR code and URL use"
                  value={endpoint.url}
                  onChange={choose}
                  options={links.map(
                    ({ kind, url }) => [url, linkKinds[kind] + " · " + new URL(url).host] as const,
                  )}
                />
              </label>
            )}
            {endpoint ? (
              <div className="access-qr">
                <img
                  alt="Pairing link. Scan to open on another device"
                  src={"data:image/svg+xml," + encodeURIComponent(endpoint.qr)}
                />
                <p>
                  {endpoint.kind === "relay"
                    ? "Scan with the W Code app or paste the link in Add a machine."
                    : endpoint.url.split("#")[0]}
                </p>
              </div>
            ) : (
              <p>
                Turn on network access or set up a relay to share a URL. Enter this code on a device that
                can already reach the machine.
              </p>
            )}
            <output aria-label="Pairing code">{code.code}</output>
            <div className="access-actions">
              {endpoint && <CopyValue label="Copy link" value={endpoint.url} />}
              <CopyValue label={endpoint ? "Copy code only" : "Copy code"} value={code.code} />
              <Button onClick={() => show(false)}>Done</Button>
            </div>
          </>
        )
      )}
    </>
  );
}
