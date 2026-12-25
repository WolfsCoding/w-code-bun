import { useId, useState } from "react";
import type { AgentReply, AgentRequest } from "../../../packages/agents";

/** The approval of T3 Code's ComposerPendingApprovalActions, which also says what a lasting one covers. */
export function Approval({
  request: { name, detail, session, project },
  reply,
  cancel,
}: {
  request: AgentRequest;
  reply: (answer: AgentReply) => Promise<void>;
  /** Stops the agent, which declines the request too. */
  cancel: () => void;
}) {
  const id = useId();
  const [pending, lock] = useState(false);
  async function answer(value: AgentReply) {
    if (pending) return;
    lock(true);
    try {
      await reply(value);
    } finally {
      lock(false);
    }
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
      </div>
    </div>
  );
}
