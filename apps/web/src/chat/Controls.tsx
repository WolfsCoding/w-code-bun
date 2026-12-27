import { useState, useRef, useEffect, useId } from "react";
import { X, ArrowUp, ChevronDown, ChevronUp, CirclePause, Pencil, Play } from "@w-code/icons";
import type { AgentRequest } from "@w-code/agents";
import type { FollowUp, Thread, Provider } from "@w-code/contracts";
import { plainMentions } from "@w-code/contracts/mentions";
import { attachedNames } from "@w-code/contracts/transcript";
import { allowsAccess } from "@w-code/policy";
import { ariaKey } from "@w-code/preferences/keys";
import { notAllowed, usePolicy } from "../policy/Managed";
import { Keys } from "../ui/Keys";
import type { View } from "./AttachmentChips";
import { moveQueued, queueNotice, removeQueued, steerBlock } from "./queue";
import { grown } from "./reply/grown";
import { Approval } from "./Approval";
import { Questions } from "./Questions";
import type { ReplyActions } from "./reply/ReplyMarkdown";
import { SecretRequest } from "./SecretRequest";
import type { RequestAnswer } from "./useChatRuns";
import { names } from "./models";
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

function QueuedBubble({ item, view }: { item: FollowUp; view: View }) {
  const { text, attachments = [] } = item;
  const images = attachments.filter((item) => item.image);
  const files = attachedNames(attachments.filter((item) => !item.image));
  return (
    <div className="chat-bubble">
      {!!images.length && (
        <div className="chat-queue-images">
          {images.map((image, index) => (
            <button key={index} aria-label={"Preview " + image.name} onClick={() => view(images, index)}>
              <img src={image.image} alt={image.name} />
            </button>
          ))}
        </div>
      )}
      {files && <small>{files}</small>}
      {text && text !== attachedNames(attachments) && <span dir="auto">{plainMentions(text)}</span>}
    </div>
  );
}

// For longer queues the last visible row is the expand button.
const visibleRows = 3;
export function Queue({
  t,
  patch,
  busy,
  sendNow,
  edit,
  cancelEdit,
  view,
  disabled,
}: Omit<Control, "close"> & {
  busy: boolean;
  /** Puts a follow-up into the message box. Absent while files are being attached to the draft. */
  edit?: (item: string) => void;
  cancelEdit: () => void;
  view: View;
  /**
   * Sends one follow-up, or the first, without waiting for a turn to complete: into the
   * running turn, or as a new one.
   */
  sendNow: (item?: string) => void;
  disabled: boolean;
}) {
  const { queue = [], editing } = t;
  const [all, showAll] = useState(false);
  const list = useId();
  const editingIndex = queue.findIndex((item) => item.id === editing?.id);
  const collapsible = queue.length > visibleRows && editingIndex < visibleRows - 1;
  const collapsed = collapsible && !all;
  const visible = collapsed ? queue.slice(0, visibleRows - 1) : queue;
  const shortcut = ariaKey("sendQueued");
  const cancel = (
    <div className="chat-queue-actions">
      Editing in the composer
      <button disabled={!edit} onClick={cancelEdit}>
        Cancel
      </button>
    </div>
  );
  return (
    <section
      className="chat-queue"
      aria-label={queue.length + (queue.length === 1 ? " queued message" : " queued messages")}
    >
      <span className="chat-queue-count" aria-live="polite">
        {queue.length} queued
      </span>
      <ol id={list}>
        {visible.map((item, i) => {
          const { id } = item;
          const editingThis = id === editing?.id;
          return (
            <li
              key={id}
              aria-label={`Queued message ${i + 1} of ${queue.length}, not sent`}
              aria-current={editingThis || undefined}
              aria-posinset={i + 1}
              aria-setsize={queue.length}
            >
              <QueuedBubble item={item} view={view} />
              {editingThis ? (
                cancel
              ) : (
                <div className="chat-queue-actions">
                  <div className="chat-queue-extra">
                    {i === 0 && busy && !t.queueHeld && (
                      <button
                        data-tip
                        aria-label="Pause queue"
                        onClick={() => patch({ queueHeld: true })}
                      >
                        <CirclePause />
                      </button>
                    )}
                    {i > 0 && (
                      <button data-tip aria-label="Move up" onClick={() => patch(moveQueued(t, id, -1))}>
                        <ChevronUp />
                      </button>
                    )}
                    {i < queue.length - 1 && (
                      <button
                        data-tip
                        aria-label="Move down"
                        onClick={() => {
                          if (collapsed && i === visible.length - 1) showAll(true);
                          patch(moveQueued(t, id, 1));
                        }}
                      >
                        <ChevronDown />
                      </button>
                    )}
                  </div>
                  {!(busy && steerBlock(t, item)) && (
                    <button
                      data-tip={busy ? "Send into the current turn" : "Send now"}
                      aria-keyshortcuts={i === 0 ? shortcut : undefined}
                      disabled={disabled || !!editing}
                      onClick={() => sendNow(id)}
                    >
                      <ArrowUp />
                      Send now
                      {i === 0 && shortcut && (
                        <Keys aria-hidden keys={shortcut.replace(/Enter$/, "↵")} />
                      )}
                    </button>
                  )}
                  <button
                    data-tip
                    aria-label="Edit follow-up"
                    disabled={!edit || !!editing}
                    onClick={() => edit!(id)}
                  >
                    <Pencil />
                  </button>
                  <button
                    data-tip
                    aria-label="Remove follow-up"
                    onClick={() => patch(removeQueued(t, id))}
                  >
                    <X />
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ol>
      {editing && editingIndex < 0 && cancel}
      {collapsible && (
        <button
          aria-controls={list}
          aria-expanded={!collapsed}
          onPointerDown={(event) => event.preventDefault()}
          onClick={(event) => {
            showAll(collapsed);
            grown(event.currentTarget);
          }}
        >
          {collapsed ? `Show all ${queue.length} queued` : "Show fewer"}
          {collapsed ? <ChevronDown /> : <ChevronUp />}
        </button>
      )}
      {!editing && (!busy || t.queueHeld) && (
        <div className="chat-queue-actions">
          <span className="chat-queue-note">{busy ? "Paused" : queueNotice(t.messages)}</span>
          <button
            disabled={!busy && disabled}
            onClick={() => (busy ? patch({ queueHeld: false }) : sendNow())}
          >
            <Play />
            Resume
          </button>
        </div>
      )}
    </section>
  );
}
