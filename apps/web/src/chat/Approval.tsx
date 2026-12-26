import { useId, useState } from "react";
import type { AgentReply, AgentRequest } from "@w-code/agents";
import { FileCode, ShieldAlert } from "@w-code/icons";
import { projectPath } from "./reply/paths";
import type { ReplyActions } from "./reply/ReplyMarkdown";

// Keep the full provider request available. Preview only an explicit replacement, never
// infer proposed contents from the current file or a previous turn.
function editPreview(detail: string, root: string) {
  const [first, ...rest] = detail.split("\n");
  if (!first.trimStart().startsWith("{")) {
    const path = projectPath(first, root);
    if (!path || !first.trim() || /[\r\0]/.test(first)) return;
    return { path, patch: rest.join("\n").trimStart() };
  }
  try {
    const { file_path, old_string, new_string, replace_all, ...other } = JSON.parse(detail);
    if (Object.keys(other).length) return;
    if (typeof file_path !== "string") return;
    const path = projectPath(file_path, root);
    if (!path) return;
    const marked = (text: string, sign: string) =>
      text
        .split("\n")
        .map((line) => sign + " " + line)
        .join("\n");
    const patch =
      typeof old_string === "string" && typeof new_string === "string"
        ? marked(old_string, "-") + "\n" + marked(new_string, "+")
        : "";
    return { path, patch, all: replace_all === true };
  } catch {
    return;
  }
}

/** The approval of T3 Code's ComposerPendingApprovalActions, which also says what a lasting one covers. */
export function Approval({
  request: { name, detail, session, project, feedback },
  reply,
  redirect,
  cancel,
  actions,
}: {
  request: AgentRequest;
  actions: ReplyActions;
  reply: (answer: AgentReply) => Promise<void>;
  /** Declines and then sends this message, for an agent that is not told why it was declined. */
  redirect?: (text: string) => Promise<void>;
  /** Stops the agent, which declines the request too. */
  cancel: () => void;
}) {
  const id = useId();
  const edit = name === "Edit" ? editPreview(detail, actions.root) : undefined;
  const lines = edit?.patch ? edit.patch.split("\n") : [];
  const blind = name === "Edit" && !lines.length;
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
    <div
      className="chat-approval scroll"
      data-unverified={blind || undefined}
      role="group"
      aria-label="Approval required"
    >
      <strong role="status" className="row">
        <ShieldAlert />
        Approval required
      </strong>
      {edit ? (
        <>
          <div className="row chat-edit-request">
            <span className="fill">{edit.all ? "Replace all matches" : "Edit file"}</span>
            <button
              onClick={() => actions.open(edit.path)}
              data-tip={"Open current file · " + edit.path}
            >
              <FileCode />
              Open current file
            </button>
          </div>
          <div className="row">
            <code className="chat-edit-path fill">{edit.path}</code>
            {edit.patch && (
              <span className="chat-change-count">
                +{lines.filter((line) => line.startsWith("+")).length} −
                {lines.filter((line) => line.startsWith("-")).length}
              </span>
            )}
          </div>
          {edit.patch ? (
            <pre className="chat-proposal">
              {lines.map((line, i) => (
                <span key={i} data-sign={line[0]}>
                  {line + "\n"}
                </span>
              ))}
            </pre>
          ) : (
            <p className="chat-missing-preview">
              No preview available. Approving lets the agent change this file without showing you the
              edit first.
            </p>
          )}
          {detail !== edit.path && (
            <details open={blind}>
              <summary>Full request</summary>
              <pre>{detail}</pre>
            </details>
          )}
        </>
      ) : (
        <pre>{name === "Command" && detail ? detail : [name, detail].filter(Boolean).join("\n")}</pre>
      )}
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
        <button
          disabled={pending}
          data-tip="Decline only this request"
          onClick={() => answer({ allow: false })}
        >
          Decline
        </button>
        <button disabled={pending} data-tip="Decline and stop the agent" onClick={cancel}>
          Stop turn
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
