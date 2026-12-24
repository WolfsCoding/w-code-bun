import { useState, useRef, useEffect, useId } from "react";
import { Check, X, ArrowUp, ArrowDown, Pencil, Play, SendHorizontal } from "lucide-react";
import { editQueued, moveQueued, queueNotice, removeQueued, steerBlock } from "./queue";
import type { AgentRequest } from "../../../packages/agents";
import type { Thread, Provider } from "../../../packages/protocol";
import { allowsAccess } from "../../../packages/policy";
import { notAllowed, usePolicy } from "../policy/Managed";
import { SecretRequest } from "./SecretRequest";
import type { RequestAnswer } from "./useChatRuns";
import { names } from "./models";
import { plainMentions } from "../../../packages/protocol/mentions";
import { permissionOptions } from "./permissions";

export function Logo({ id }: { id: Provider }) {
  return <img className="provider" alt={names[id]} src={"/" + id + ".svg"} />;
}

/** T3 Code's EffortGlyph: rising bars on whole pixels, filled up to the current level. */
export function EffortGlyph({ count, filled, label }: { count: number; filled: number; label: string }) {
  const height = 12;
  const width = 4 * count - 2;
  const step = Math.max(1, Math.round(height / 2 / Math.max(count - 1, 1)));
  return (
    <svg className="chat-bars" role="img" aria-label={label} width={width} height={height}>
      {Array.from({ length: count }, (_, i) => {
        const bar = height - (count - 1 - i) * step;
        return (
          <rect
            key={i}
            x={i * 4}
            y={height - bar}
            width={2}
            height={bar}
            fill="currentColor"
            opacity={i < filled ? 1 : 0.4}
          />
        );
      })}
    </svg>
  );
}
type Control = { t: Thread; patch: (p: Partial<Thread>) => void; close: () => void };

// The popup of T3 Code's ComposerPermissionsSection: one row of modes, the shown mode named below.
export function Permissions({ t, patch, close }: Control) {
  const id = useId();
  const modes = useRef<HTMLDivElement>(null);
  // Hover or keyboard focus previews a mode's name and description before a pick.
  const [preview, setPreview] = useState<Thread["access"]>();
  const policy = usePolicy();
  const options = permissionOptions(t.provider).map((option) =>
    allowsAccess(policy, option.mode)
      ? { ...option, refused: false }
      : { ...option, refused: true, description: notAllowed(policy!) },
  );
  const shown = options.find((option) => option.mode === (preview ?? t.access))!;
  useEffect(() => {
    modes.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
  }, []);
  return (
    <div className="popup chat-permissions" role="menu" aria-label="Permissions">
      <div className="chat-permissions-title">Permissions</div>
      <div
        ref={modes}
        className="chat-permission-modes"
        role="group"
        aria-label="Permissions"
        onKeyDown={(event) => {
          const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
          if (!step && event.key !== "Home" && event.key !== "End") return;
          const items = [...event.currentTarget.querySelectorAll<HTMLElement>("button")];
          const next = step
            ? items[items.indexOf(document.activeElement as HTMLElement) + step]
            : items.at(event.key === "Home" ? 0 : -1);
          event.preventDefault();
          next?.focus();
        }}
      >
        {options.map(({ mode, label, icon: Icon, refused }) => (
          <button
            key={mode}
            role="menuitemradio"
            aria-checked={mode === t.access}
            aria-label={label}
            aria-disabled={refused || undefined}
            aria-describedby={id + mode}
            tabIndex={mode === t.access ? 0 : -1}
            onPointerEnter={() => setPreview(mode)}
            onPointerLeave={() => setPreview(undefined)}
            onFocus={() => setPreview(mode)}
            onBlur={() => setPreview(undefined)}
            onClick={() => {
              if (refused) return;
              // A provider session keeps the permissions it started with. One that is still to be
              // copied gets the thread's.
              if (mode !== t.access)
                patch({ access: mode, sessionId: t.forkSession ? t.sessionId : undefined });
              close();
            }}
          >
            <Icon aria-hidden="true" />
          </button>
        ))}
      </div>
      {options.map((option) => (
        <span key={option.mode} id={id + option.mode} hidden>
          {[option.description, option.off].filter(Boolean).join(" ")}
        </span>
      ))}
      <div className="chat-permission-shown" aria-hidden="true">
        <span className={shown.mode === t.access ? "current" : undefined}>{shown.label}</span>
        <small>{shown.description}</small>
        <small>{shown.off}</small>
      </div>
    </div>
  );
}

export function Request({
  request,
  respond,
}: {
  request: AgentRequest;
  respond: (id: string, answer: RequestAnswer) => Promise<void>;
}) {
  const [fields, setFields] = useState<Record<number, { choices: string[]; custom: string }>>({});
  const [pending, lock] = useState(false);
  const { questions } = request;
  const answers = Object.fromEntries(
    (questions ?? []).map((q, i) => {
      const field = fields[i];
      return [
        q.question,
        field ? [...field.choices, field.custom.trim()].filter(Boolean).join(", ") : "",
      ];
    }),
  );
  async function reply(allow: boolean) {
    if (pending) return;
    lock(true);
    try {
      await respond(request.id, allow && questions?.length ? { allow, answers } : { allow });
    } finally {
      lock(false);
    }
  }
  if (request.secret)
    return (
      <SecretRequest
        detail={request.detail}
        secret={request.secret}
        reply={(answer) => respond(request.id, answer)}
      />
    );
  if (!questions?.length) {
    return (
      <div className="chat-approval scroll" role="group" aria-label="Approval required">
        <strong role="status">Approval required</strong>
        <pre>
          {request.name === "Command" && request.detail
            ? request.detail
            : [request.name, request.detail].filter(Boolean).join("\n")}
        </pre>
        <div className="chat-approval-actions">
          <button disabled={pending} data-tip="Approve this request once" onClick={() => reply(true)}>
            Approve
          </button>
          <button disabled={pending} onClick={() => reply(false)}>
            Decline
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="chat-request scroll" role="group" aria-label="Agent questions">
      {questions.map((q, i) => {
        const { choices, custom } = fields[i] ?? { choices: [], custom: "" };
        return (
          <div key={i} role="group" aria-label={q.question}>
            <strong>{q.header?.trim() || "Waiting for input"}</strong>
            <p>{q.question}</p>
            {q.options?.map((o) => (
              <label key={o.label} data-tip={o.description}>
                <input
                  type={q.multiSelect ? "checkbox" : "radio"}
                  aria-description={o.description}
                  name={"question-" + i}
                  checked={choices.includes(o.label)}
                  onChange={(event) => {
                    const selected = q.multiSelect ? new Set(choices) : new Set<string>();
                    if (event.target.checked) selected.add(o.label);
                    else selected.delete(o.label);
                    setFields({
                      ...fields,
                      [i]: { choices: [...selected], custom: q.multiSelect ? custom : "" },
                    });
                  }}
                />
                {o.label}
              </label>
            ))}
            {!q.closed && (
              <input
                type="text"
                aria-label={q.question}
                placeholder={q.optional ? "Write an answer, or leave it empty…" : "Write an answer…"}
                value={custom}
                onChange={(event) =>
                  setFields({
                    ...fields,
                    [i]: { choices: q.multiSelect ? choices : [], custom: event.target.value },
                  })
                }
              />
            )}
          </div>
        );
      })}
      <div className="chat-approval-actions">
        <button
          disabled={pending || questions.some((q) => !q.optional && !answers[q.question]?.trim())}
          onClick={() => reply(true)}
        >
          Submit answers
        </button>
        <button disabled={pending} onClick={() => reply(false)}>
          Skip
        </button>
      </div>
    </div>
  );
}

export function Queue({
  t,
  patch,
  busy,
  sendNow,
  disabled,
}: Omit<Control, "close"> & {
  busy: boolean;
  /**
   * Sends one follow-up, or the first, without waiting for a turn to complete: into the
   * running turn, or as a new one.
   */
  sendNow: (item?: string) => void;
  disabled: boolean;
}) {
  const queue = t.queue ?? [];
  const [editing, edit] = useState("");
  const [text, change] = useState("");
  if (!queue.length) return null;
  return (
    <div className="chat-banner chat-queue scroll">
      <div className="row">
        <strong>{queue.length} queued</strong>
        <span className="fill chat-queue-note">
          {!busy ? queueNotice(t.messages) : t.queueHeld ? "Paused" : "Starts when this turn completes"}
        </span>
        {busy && (
          <button onClick={() => patch({ queueHeld: !t.queueHeld })} disabled={!!editing}>
            {t.queueHeld ? "Resume" : "Pause"}
          </button>
        )}
        {!busy && (
          <button disabled={disabled || !!editing} onClick={() => sendNow()}>
            <Play />
            Resume
          </button>
        )}
      </div>
      {queue.map((item, i) => (
        <div className="row" key={item.id}>
          {editing === item.id ? (
            <>
              <input aria-label="Edit follow-up" value={text} onChange={(e) => change(e.target.value)} />
              <button
                data-tip
                aria-label="Save follow-up"
                disabled={!text.trim()}
                onClick={() => {
                  patch(editQueued(t, item.id, text));
                  edit("");
                }}
              >
                <Check />
              </button>
              <button data-tip aria-label="Cancel edit" onClick={() => edit("")}>
                <X />
              </button>
            </>
          ) : (
            <>
              <span className="clip fill" data-tip={plainMentions(item.text)}>
                {plainMentions(item.text)}
              </span>
              {i > 0 && (
                <button data-tip aria-label="Move up" onClick={() => patch(moveQueued(t, item.id, -1))}>
                  <ArrowUp />
                </button>
              )}
              {i < queue.length - 1 && (
                <button data-tip aria-label="Move down" onClick={() => patch(moveQueued(t, item.id, 1))}>
                  <ArrowDown />
                </button>
              )}
              {!(busy && steerBlock(t, item)) && (
                <button
                  data-tip
                  aria-label={busy ? "Send into the current turn" : "Send now"}
                  disabled={disabled}
                  onClick={() => sendNow(item.id)}
                >
                  <SendHorizontal />
                </button>
              )}
              <button
                data-tip
                aria-label="Edit follow-up"
                onClick={() => {
                  change(item.text);
                  patch({ queueHeld: true });
                  edit(item.id);
                }}
              >
                <Pencil />
              </button>
              <button
                data-tip
                aria-label="Remove follow-up"
                onClick={() => patch(removeQueued(t, item.id))}
              >
                <X />
              </button>
            </>
          )}
        </div>
      ))}
    </div>
  );
}
