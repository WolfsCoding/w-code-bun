import { useState } from "react";
import { Eye, EyeOff, KeyRound } from "@w-code/icons";
import type { AgentRequest } from "@w-code/agents";
import { TextField } from "../ui/TextField";
import type { RequestAnswer } from "./useChatRuns";

/** The private card of T3 Code's SecretRequestCard. What is typed here goes to the host only. */
export function SecretRequest({
  detail,
  secret: { names, url },
  reply,
}: Pick<AgentRequest, "detail"> & {
  secret: NonNullable<AgentRequest["secret"]>;
  reply: (answer: RequestAnswer) => Promise<void>;
}) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [shown, show] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ready = names.every((name) => values[name]?.trim());
  async function send(answer: RequestAnswer) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await reply(answer);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
    setBusy(false);
  }
  return (
    <form
      className="chat-request chat-secret-request scroll"
      aria-label="Secret requested"
      autoComplete="off"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) void send({ secrets: values });
      }}
    >
      <div className="row">
        <KeyRound aria-hidden />
        <strong className="fill">The agent asks for {names.length > 1 ? "secrets" : "a secret"}</strong>
        <button
          type="button"
          data-tip
          aria-label={shown ? "Hide what you type" : "Show what you type"}
          onClick={() => show(!shown)}
        >
          {shown ? <EyeOff /> : <Eye />}
        </button>
      </div>
      <p>{detail}</p>
      {url && (
        <p>
          <a href={url} target="_blank" rel="noopener noreferrer" data-tip={url}>
            {new URL(url).host}
          </a>
        </p>
      )}
      {names.map((name, i) => (
        <label key={name}>
          <span>{name}</span>
          <TextField
            type={shown ? "text" : "password"}
            // Browsers offer saved logins for "off", but not for a new password.
            autoComplete="new-password"
            spellCheck={false}
            autoFocus={i === 0}
            disabled={busy}
            value={values[name] ?? ""}
            onChange={(event) => setValues({ ...values, [name]: event.target.value })}
          />
        </label>
      ))}
      <p className="muted">
        Kept out of the chat, in a private file the agent's commands can read for 24 hours. A 1Password
        reference like op://vault/item/field works too.
      </p>
      {error && <p role="alert">{error}</p>}
      <div className="chat-approval-actions">
        <button disabled={busy || !ready}>Save securely</button>
        <button type="button" disabled={busy} onClick={() => send({ allow: false })}>
          Decline
        </button>
      </div>
    </form>
  );
}
