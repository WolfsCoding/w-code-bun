import { useState, useRef, useEffect, useId } from "react";
import { Check, X, ArrowUp, ArrowDown, Paperclip, Pencil, Play, SendHorizontal } from "@w-code/icons";
import { attachedNames } from "@w-code/contracts/transcript";
import { moveQueued, queueNotice, removeQueued, steerBlock } from "./queue";
import type { AgentRequest } from "@w-code/agents";
import type { FollowUp, Thread, Provider } from "@w-code/contracts";
import { allowsAccess } from "@w-code/policy";
import { notAllowed, usePolicy } from "../policy/Managed";
import { Approval } from "./Approval";
import { Questions } from "./Questions";
import type { ReplyActions } from "./reply/ReplyMarkdown";
import { SecretRequest } from "./SecretRequest";
import type { RequestAnswer } from "./useChatRuns";
import { names } from "./models";
import { plainMentions } from "@w-code/contracts/mentions";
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
              // Every turn starts the agent in the thread's mode, also when it resumes a session.
              if (mode !== t.access) patch({ access: mode });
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
  redirect,
  cancel,
  actions,
}: {
  request: AgentRequest;
  respond: (id: string, answer: RequestAnswer) => Promise<void>;
  /** Declines what waits for approval and sends the agent this instead. */
  redirect?: (text: string) => Promise<void>;
  /** Stops the agent that asks. */
  cancel: () => void;
  actions: ReplyActions;
}) {
  const reply = (answer: RequestAnswer) => respond(request.id, answer);
  if (request.secret)
    return <SecretRequest detail={request.detail} secret={request.secret} reply={reply} />;
  if (request.questions?.length) return <Questions request={request} reply={reply} actions={actions} />;
  return (
    <Approval request={request} reply={reply} redirect={redirect} cancel={cancel} actions={actions} />
  );
}

const labelOf = ({ text, attachments }: FollowUp) => plainMentions(text) || attachedNames(attachments);
export function Queue({
  t,
  patch,
  busy,
  sendNow,
  edit,
  disabled,
}: Omit<Control, "close"> & {
  busy: boolean;
  /** Puts a follow-up into the message box. Absent while files are being attached to the draft. */
  edit?: (item: string) => void;
  /**
   * Sends one follow-up, or the first, without waiting for a turn to complete: into the
   * running turn, or as a new one.
   */
  sendNow: (item?: string) => void;
  disabled: boolean;
}) {
  const { queue = [], editing } = t;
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
          <span className="clip fill" data-tip={labelOf(item)}>
            {labelOf(item)}
          </span>
          {!!item.attachments?.length && (
            <small className="row chat-queue-files" data-tip={attachedNames(item.attachments)}>
              <Paperclip />
              {item.attachments.length}
            </small>
          )}
          {editing?.id === item.id ? (
            <small className="chat-queue-files">Editing</small>
          ) : (
            <>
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
                  disabled={disabled || !!editing}
                  onClick={() => sendNow(item.id)}
                >
                  <SendHorizontal />
                </button>
              )}
              <button
                data-tip
                aria-label="Edit follow-up"
                disabled={!edit || !!editing}
                onClick={() => edit!(item.id)}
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
