import { useState } from "react";
import { DialogActions, DialogButton, Modal } from "../ui/dialogs";
import { TextField } from "../ui/TextField";
import { detectSecret, secretName } from "./attachments";

/** What the dialog opens with. `text` is the paste an API key was found in. */
export type SecretDraft = { name: string; value: string; text?: string };

/** Names a secret and hands its value to the host. The value is kept nowhere else. */
export function SecretDialog({
  secret,
  save,
  asText,
  close,
}: {
  secret: SecretDraft;
  /** Closes the dialog once the secret is attached. */
  save: (name: string, value: string) => Promise<void>;
  asText: (text: string) => void;
  close: () => void;
}) {
  const [name, setName] = useState(secret.name);
  const [value, setValue] = useState(secret.value);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { text } = secret;
  const pasted = text !== undefined;
  // A key typed into the name field would end up in the message.
  const named = secretName.test(name) && !detectSecret(name);
  return (
    <Modal
      label="Attach secret"
      className="wc-confirm pj-action chat-secret"
      dismissable={false}
      close={close}
    >
      <form
        onSubmit={async (event) => {
          event.preventDefault();
          if (busy || !named || !value.trim()) return;
          setBusy(true);
          try {
            await save(name, value);
          } catch (reason) {
            setError(reason instanceof Error ? reason.message : String(reason));
            setBusy(false);
          }
        }}
      >
        <div className="wc-confirm-copy">
          <h2>{pasted ? "Attach this key as a secret?" : "Attach secret"}</h2>
          <p>Kept out of the chat, in a private file the agent's commands can read for 24 hours.</p>
        </div>
        <div className="pj-picker-body">
          <label className="pj-picker-field">
            <span className="pj-picker-label">Name</span>
            <TextField
              code
              data-initial-focus={!pasted || undefined}
              placeholder="API_KEY"
              autoComplete="off"
              spellCheck={false}
              maxLength={64}
              aria-invalid={!!name && !named}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
            {!!name && !named && <small>Use letters, digits and underscores, such as API_KEY.</small>}
          </label>
          <label className="pj-picker-field">
            <span className="pj-picker-label">Value</span>
            <TextField
              type="password"
              code
              // Browsers offer saved logins for "off", but not for a new password.
              autoComplete="new-password"
              value={value}
              onChange={(event) => setValue(event.target.value)}
            />
            <small>Or a 1Password reference like op://vault/item/field.</small>
          </label>
          {error && <p role="alert">{error}</p>}
        </div>
        <DialogActions busy={busy}>
          <DialogButton onClick={close}>Cancel</DialogButton>
          {pasted && (
            <DialogButton disabled={busy} onClick={() => asText(text)}>
              Paste as text
            </DialogButton>
          )}
          <DialogButton
            type="submit"
            variant="primary"
            data-initial-focus={pasted || undefined}
            disabled={busy || !named || !value.trim()}
          >
            Attach
          </DialogButton>
        </DialogActions>
      </form>
    </Modal>
  );
}
