import { call } from "../api";
import type { Model } from "../../../packages/agents/catalog";
import { useState, useRef, useLayoutEffect, useEffect, useId } from "react";
import { Check, Search, X, ArrowUp, ArrowDown, Pencil, Play, SendHorizontal } from "lucide-react";
import { editQueued, moveQueued, queueNotice, removeQueued, steerBlock } from "./queue";
import type { AgentRequest, AgentReply } from "../../../packages/agents";
import type { Info, Thread, Provider } from "../../../packages/protocol";
import { permissionOptions } from "./permissions";
import { Select } from "../ui/Select";

export const names = { claude: "Claude Code", codex: "Codex" };
const models: Record<Provider, Record<string, string>> = {
  codex: { "gpt-6.3-astra": "GPT-6.3 Astra", "gpt-6.2-sol": "GPT-6.2 Sol" },
  claude: {
    "claude-opus-5-5": "Opus 5.5",
    "claude-fable-5-2": "Fable 5.2",
    "claude-sonnet-5-5": "Sonnet 5.5",
  },
};
export function display(t: Thread) {
  return Object.hasOwn(models[t.provider], t.model)
    ? models[t.provider][t.model]
    : t.model || names[t.provider];
}
export function Logo({ id }: { id: Provider }) {
  return <img className="provider" alt={names[id]} src={"/" + id + ".svg"} />;
}
type Control = { t: Thread; patch: (p: Partial<Thread>) => void; close: () => void };

export function ModelPicker({ t, patch, close, info }: Control & { info: Info }) {
  const ref = useRef<HTMLDivElement>(null);
  const [provider, select] = useState(t.provider);
  const [q, query] = useState("");
  const [index, focus] = useState(0);
  const [catalog, update] = useState<Partial<Record<Provider, Model[]>>>({});
  useEffect(() => {
    if (info.providers[provider])
      void call("models", provider)
        .then((list) => update((prev) => ({ ...prev, [provider]: list })))
        .catch(() => {});
  }, [provider]);
  const live = catalog[provider];
  const choices = [
    ["", "CLI default"],
    ...(live?.length ? live.map((m) => [m.id, m.name]) : Object.entries(models[provider])),
  ].filter(([id, name]) => (id + " " + name).toLowerCase().includes(q.trim().toLowerCase()));
  if (q.trim() && /^[\w][\w.:@/\[\]-]*$/.test(q.trim()) && !choices.some(([id]) => id === q.trim()))
    choices.push([q.trim(), "Use " + q.trim()]);
  function pick(model: string) {
    patch({ provider, model, ...(t.provider !== provider ? { sessionId: undefined } : {}) });
    close();
  }
  useLayoutEffect(() => {
    function position() {
      const node = ref.current!;
      const anchor = node.parentElement!.getBoundingClientRect();
      node.style.left = Math.max(8, Math.min(innerWidth - 8, anchor.right) - node.offsetWidth) + "px";
      node.style.top =
        Math.max(
          8,
          Math.min(innerHeight - node.offsetHeight - 8, anchor.bottom - node.offsetHeight - 46),
        ) + "px";
    }
    position();
    window.addEventListener("resize", position);
    return () => window.removeEventListener("resize", position);
  }, []);
  return (
    <div ref={ref} className="chat-models popup" role="dialog" aria-label="Models">
      <div className="chat-providers">
        {(["codex", "claude"] as const).map((p) => (
          <button
            key={p}
            data-tip
            aria-label={names[p]}
            aria-pressed={p === provider}
            onClick={() => {
              select(p);
              query("");
              focus(0);
            }}
          >
            <Logo id={p} />
          </button>
        ))}
      </div>
      <div className="catalog">
        <label className="row">
          <Search />
          <input
            autoFocus
            aria-label="Search models"
            placeholder="Search models…"
            value={q}
            onChange={(e) => {
              query(e.target.value);
              focus(0);
            }}
            onKeyDown={(e) => {
              if (["ArrowDown", "ArrowUp"].includes(e.key)) {
                e.preventDefault();
                focus((index + (e.key === "ArrowUp" ? -1 : 1) + choices.length) % (choices.length || 1));
              }
              if (e.key === "Enter" && choices[index]) pick(choices[index][0]);
            }}
          />
        </label>
        <div className="scroll">
          {choices.map(([id, name], i) => (
            <button
              className={index === i ? "highlight" : ""}
              key={id}
              onMouseMove={() => focus(i)}
              onClick={() => pick(id)}
            >
              <Logo id={provider} />
              <span className="clip fill">{name}</span>
              {t.provider === provider && t.model === id && <Check />}
            </button>
          ))}
          {!choices.length && <p>No matching models</p>}
        </div>
      </div>
      <div className="chat-traits">
        <div className="clip">{names[provider]}</div>
        <small>Effort</small>
        <Select
          label="Reasoning effort"
          value={t.effort ?? ""}
          onChange={(effort) => patch({ effort: effort || undefined })}
          options={[
            ["", "Default"],
            ["low", "Low"],
            ["medium", "Medium"],
            ["high", "High"],
          ]}
        />
        {!info.providers[provider] && <p>CLI not installed</p>}
      </div>
      <div className="row model-footer">
        Type a custom model ID to use it.
        <span className="fill" />
        <button data-tip aria-label="Close models" onClick={close}>
          <X />
        </button>
      </div>
    </div>
  );
}

// The popup of T3 Code's ComposerPermissionsSection: one row of modes, the shown mode named below.
export function Permissions({ t, patch, close }: Control) {
  const id = useId();
  const modes = useRef<HTMLDivElement>(null);
  // Hover or keyboard focus previews a mode's name and description before a pick.
  const [preview, setPreview] = useState<Thread["access"]>();
  const options = permissionOptions(t.provider);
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
        {options.map(({ mode, label, icon: Icon }) => (
          <button
            key={mode}
            role="menuitemradio"
            aria-checked={mode === t.access}
            aria-label={label}
            aria-describedby={id + mode}
            tabIndex={mode === t.access ? 0 : -1}
            onPointerEnter={() => setPreview(mode)}
            onPointerLeave={() => setPreview(undefined)}
            onFocus={() => setPreview(mode)}
            onBlur={() => setPreview(undefined)}
            onClick={() => {
              // A provider session keeps the permissions it started with.
              if (mode !== t.access) patch({ access: mode, sessionId: undefined });
              close();
            }}
          >
            <Icon aria-hidden="true" />
          </button>
        ))}
      </div>
      {options.map((option) => (
        <span key={option.mode} id={id + option.mode} hidden>
          {option.description}
        </span>
      ))}
      <div className="chat-permission-shown" aria-hidden="true">
        <span className={shown.mode === t.access ? "current" : undefined}>{shown.label}</span>
        <small>{shown.description}</small>
      </div>
    </div>
  );
}

export function Request({
  request,
  respond,
}: {
  request: AgentRequest;
  respond: (id: string, reply: AgentReply) => Promise<void>;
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
            <input
              type="text"
              aria-label={q.question}
              placeholder="Write an answer…"
              value={custom}
              onChange={(event) =>
                setFields({
                  ...fields,
                  [i]: { choices: q.multiSelect ? choices : [], custom: event.target.value },
                })
              }
            />
          </div>
        );
      })}
      <div className="chat-approval-actions">
        <button
          disabled={pending || questions.some((q) => !answers[q.question]?.trim())}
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
    <div className="chat-queue scroll">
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
              <span className="clip fill" data-tip={item.text}>
                {item.text}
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
