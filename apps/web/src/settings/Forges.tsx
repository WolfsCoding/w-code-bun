import { useEffect, useState, type FormEvent } from "react";
import { LogOut } from "@w-code/icons";
import {
  hostOf,
  serviceIds,
  services,
  trackers,
  type ForgeAccount,
  type ServiceId,
  type SignIn,
} from "@w-code/forges/services";
import { t } from "../i18n";
import { call } from "../app/api";
import { ConfirmDialog, DialogActions, DialogButton, Modal } from "../ui/dialogs";
import { TextField } from "../ui/TextField";
import { Row } from "./Controls";
import "./forges.css";

function SignInDialog({
  service,
  signedIn,
  save,
  close,
}: {
  service: ServiceId;
  signedIn: ForgeAccount[];
  save: (input: SignIn) => Promise<void>;
  close: () => void;
}) {
  const { name, site, address: field, email: needsEmail, token: secret, hostLabels } = services[service];
  const [address, setAddress] = useState(
    site && !signedIn.some((account) => account.site === site) ? site : "",
  );
  const [sshHost, setSshHost] = useState("");
  const [email, setEmail] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const text = { type: "text", autoComplete: "off", spellCheck: false };
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setFailure("");
    try {
      await save({
        service,
        token,
        ...(field && { address }),
        ...(sshHost && { sshHost }),
        ...(needsEmail && { email }),
      });
      close();
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error));
      setBusy(false);
    }
  }
  const title = "Sign in to " + name;
  return (
    <Modal label={title} className="wc-confirm pj-action mcp-dialog" dismissable={false} close={close}>
      <form onSubmit={submit} noValidate>
        <div className="wc-confirm-copy">
          <h2>{title}</h2>
          <p>
            The token stays in this computer's credential store. It is only sent to{" "}
            {field ? "the address you enter here" : name}.
          </p>
        </div>
        <div className="pj-picker-body">
          {field && (
            <label className="pj-picker-field">
              <span className="pj-picker-label">{field.label}</span>
              <TextField
                {...text}
                data-initial-focus
                inputMode="url"
                placeholder={field.placeholder}
                value={address}
                onChange={(e) => setAddress(e.target.value)}
              />
            </label>
          )}
          {hostLabels && address.trim().replace(/\/+$/, "") !== site && (
            <label className="pj-picker-field">
              <span className="pj-picker-label">SSH host, if it differs</span>
              <TextField
                {...text}
                placeholder="ssh.example.com"
                value={sshHost}
                onChange={(e) => setSshHost(e.target.value)}
              />
            </label>
          )}
          {needsEmail && (
            <label className="pj-picker-field">
              <span className="pj-picker-label">Email</span>
              <TextField
                {...text}
                data-initial-focus={field ? undefined : true}
                inputMode="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </label>
          )}
          <label className="pj-picker-field">
            <span className="pj-picker-label">{secret.label}</span>
            <TextField
              {...text}
              type="password"
              // Browsers offer saved logins for "off", but not for a new password.
              autoComplete="new-password"
              data-initial-focus={field || needsEmail ? undefined : true}
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
            <small>
              {secret.hint}{" "}
              {secret.page && (
                <a href={secret.page} target="_blank" rel="noopener noreferrer">
                  Create one
                </a>
              )}
            </small>
          </label>
          {failure && <p role="alert">{failure}</p>}
        </div>
        <DialogActions busy={busy}>
          <DialogButton onClick={close}>Cancel</DialogButton>
          <DialogButton type="submit" variant="primary" aria-disabled={busy}>
            {busy ? "Signing in…" : "Sign in"}
          </DialogButton>
        </DialogActions>
      </form>
    </Modal>
  );
}

/** Signing in to the services besides GitHub, which has the GitHub CLI for that. */
export function Forges({ group }: { group: "code" | "issues" }) {
  const [accounts, setAccounts] = useState<ForgeAccount[]>();
  const [failure, setFailure] = useState("");
  const [signingIn, signIn] = useState<ServiceId>();
  const [leaving, leave] = useState<ForgeAccount>();
  useEffect(() => {
    let active = true;
    call("forgeAccounts")
      .then((next) => active && setAccounts(next))
      .catch((error: Error) => active && setFailure(error.message));
    return () => {
      active = false;
    };
  }, []);
  const rows = serviceIds.filter((id) => trackers.includes(id) === (group === "issues"));
  return (
    <>
      {rows.map((id) => {
        const { name, offers, address } = services[id];
        const mine = accounts?.filter((account) => account.service === id) ?? [];
        return (
          <Row
            key={id}
            id={"forge-" + id}
            title={name}
            description={
              mine.length ? (
                <span className="forge-accounts">
                  {mine.map((account) => (
                    <span key={account.id}>
                      <span className="pref-found">
                        {t("Signed in as {account}", { account: account.login })} ·{" "}
                        {hostOf(account.site)}
                      </span>
                      <button
                        data-tip
                        aria-label={t("Sign out of {name}", { name: hostOf(account.site) })}
                        onClick={() => leave(account)}
                      >
                        <LogOut />
                      </button>
                    </span>
                  ))}
                </span>
              ) : (
                t(offers)
              )
            }
          >
            <button className="pref-action" disabled={!accounts} onClick={() => signIn(id)}>
              {!mine.length
                ? t("Sign in…")
                : address || id === "linear"
                  ? t("Add account…")
                  : t("Change token…")}
            </button>
          </Row>
        );
      })}
      {failure && <p role="alert">{failure}</p>}
      {signingIn && accounts && (
        <SignInDialog
          service={signingIn}
          signedIn={accounts}
          save={async (input) => setAccounts(await call("signInForge", input))}
          close={() => signIn(undefined)}
        />
      )}
      {leaving && (
        <ConfirmDialog
          dialog={{
            title: t("Sign out of {name}?", { name: hostOf(leaving.site) }),
            description: t(
              "The saved token is deleted from this computer. It keeps working elsewhere until you revoke it there.",
            ),
            confirmLabel: t("Sign out"),
            destructive: true,
            onConfirm: () =>
              call("signOutForge", leaving.id)
                .then(setAccounts)
                .catch((error: Error) => setFailure(error.message)),
          }}
          close={() => leave(undefined)}
        />
      )}
    </>
  );
}
