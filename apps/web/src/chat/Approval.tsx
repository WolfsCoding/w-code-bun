import { useId, useState } from "react";
import type { AgentReply, AgentRequest } from "@w-code/agents";

/** The approval of T3 Code's ComposerPendingApprovalActions, which also says what a lasting one covers. */
export function Approval({
  request: { name, detail, session, project, feedback },
  reply,
  redirect,
  cancel,
}: {
  request: AgentRequest;
  reply: (answer: AgentReply) => Promise<void>;
  /** Declines and then sends this message, for an agent that is not told why it was declined. */
  redirect?: (text: string) => Promise<void>;
  /** Stops the agent, which declines the request too. */
  cancel: () => void;
}) {
  const id = useId();
  const [pending, lock] = useState(false);
  const [text, type] = useState("");
  const hint = feedback
    ? "Send feedback to decline this request"
    : "Send a message to decline and redirect the agent";
  async function run(action: () => Promise<void>) {
    if (pending) return;
    lock(true);
    try {
      await action();
    } finally {
      lock(false);
    }
  }
  const answer = (value: AgentReply) => run(() => reply(value));
  function decline() {
    const said = text.trim();
    if (!said) return;
    if (feedback) void answer({ allow: false, feedback: said });
    else void run(() => redirect!(said));
  }
  return (
    <div className="chat-approval scroll" role="group" aria-label="Approval required">
      <strong role="status">Approval required</strong>
      <pre>{name === "Command" && detail ? detail : [name, detail].filter(Boolean).join("\n")}</pre>
      {session && (
        <p id={id} className="muted">
          “Always allow” covers {session}. This session lasts until W Code closes or this thread’s
          permissions change.
          {project && " This project means all its threads, until you take it back in Settings."}
        </p>
      )}
      <div className="chat-approval-actions">
        <button
          disabled={pending}
          data-tip="Approve this request once"
          onClick={() => answer({ allow: true })}
        >
          Approve
        </button>
        {session && (
          <button
            disabled={pending}
            aria-describedby={id}
            onClick={() => answer({ allow: true, remember: "session" })}
          >
            Always allow this session
          </button>
        )}
        {project && (
          <button
            disabled={pending}
            aria-describedby={id}
            onClick={() => answer({ allow: true, remember: "project" })}
          >
            Always allow in this project
          </button>
        )}
        <button disabled={pending} onClick={() => answer({ allow: false })}>
          Decline
        </button>
        <button disabled={pending} data-tip="Decline and stop the agent" onClick={cancel}>
          Cancel
        </button>
        {(feedback || redirect) && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              decline();
            }}
          >
            <input
              className="wc-field"
              aria-label={hint}
              placeholder={hint}
              value={text}
              readOnly={pending}
              onChange={(e) => type(e.target.value)}
            />
          </form>
        )}
      </div>
    </div>
  );
}
