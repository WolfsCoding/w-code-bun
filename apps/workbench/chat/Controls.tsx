import { call } from "../api";
import type { Model } from "../../../packages/agents/catalog";
import { useState, useRef, useLayoutEffect, useEffect } from "react";
import {
  Check,
  Search,
  ShieldCheck,
  ShieldAlert,
  X,
  ArrowUp,
  ArrowDown,
  Pencil,
  Play,
} from "lucide-react";
import type { AgentRequest, AgentReply } from "../../../packages/agents";
import type { Info, Thread, Provider } from "../../../packages/protocol";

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
            title={names[p]}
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
        <select
          aria-label="Reasoning effort"
          value={t.effort ?? ""}
          onChange={(e) => patch({ effort: (e.target.value || undefined) as Thread["effort"] })}
        >
          <option value="">Default</option>
          {["low", "medium", "high"].map((level) => (
            <option key={level} value={level}>
              {level[0].toUpperCase() + level.slice(1)}
            </option>
          ))}
        </select>
        {!info.providers[provider] && <p>CLI not installed</p>}
      </div>
      <div className="row model-footer">
        Type a custom model ID to use it.
        <span className="fill" />
        <button title="Close models" onClick={close}>
          <X />
        </button>
      </div>
    </div>
  );
}

export function Permissions({ t, patch, close }: Control) {
  return (
    <div className="popup chat-permissions">
      <small>Permissions</small>
      {(["read-only", "workspace-write"] as const).map((access) => (
        <button
          className="item"
          key={access}
          onClick={() => {
            if (t.access !== access) patch({ access, sessionId: undefined, plan: false });
            close();
          }}
        >
          {access === "read-only" ? <ShieldCheck /> : <ShieldAlert />}
          <span className="fill">
            {access === "read-only" ? "Read only" : "Workspace write"}
            <small>
              {access === "read-only" ? "Inspect without edits." : "Confirm before each run."}
            </small>
          </span>
          {t.access === access && <Check />}
        </button>
      ))}
      <div className="rule" />
      <button
        className="item"
        onClick={() => {
          patch({ plan: !t.plan });
          close();
        }}
      >
        Plan before making changes {t.plan && <Check />}
      </button>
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
          <button disabled={pending} title="Approve this request once" onClick={() => reply(true)}>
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
        const header = "header" in q && typeof q.header === "string" && q.header;
        return (
          <div key={i} role="group" aria-label={q.question}>
            <strong>{header || "Waiting for input"}</strong>
            <p>{q.question}</p>
            {q.options?.map((o, j) => (
              <label key={o.label} title={o.description}>
                <input
                  type={q.multiSelect ? "checkbox" : "radio"}
                  name={"question-" + i}
                  autoFocus={!i && !j}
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
              autoFocus={!i && !q.options?.length}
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
  resume,
  disabled,
}: Omit<Control, "close"> & { busy: boolean; resume: () => void; disabled: boolean }) {
  const queue = t.queue ?? [];
  const [editing, edit] = useState("");
  const [text, change] = useState("");
  function move(i: number, by: number) {
    const next = queue.slice();
    next.splice(i + by, 0, ...next.splice(i, 1));
    patch({ queue: next });
  }
  if (!queue.length) return null;
  return (
    <div className="chat-queue scroll">
      <div className="row">
        <strong className="fill">{queue.length} queued</strong>
        {busy && (
          <button onClick={() => patch({ queueHeld: !t.queueHeld })} disabled={!!editing}>
            {t.queueHeld ? "Resume" : "Pause"}
          </button>
        )}
        {!busy && (
          <button disabled={disabled || !!editing} onClick={resume}>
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
                title="Save follow-up"
                disabled={!text.trim()}
                onClick={() => {
                  patch({ queue: queue.map((q) => (q.id === item.id ? { ...q, text } : q)) });
                  edit("");
                }}
              >
                <Check />
              </button>
              <button title="Cancel edit" onClick={() => edit("")}>
                <X />
              </button>
            </>
          ) : (
            <>
              <span className="clip fill" title={item.text}>
                {item.text}
              </span>
              {i > 0 && (
                <button title="Move up" onClick={() => move(i, -1)}>
                  <ArrowUp />
                </button>
              )}
              {i < queue.length - 1 && (
                <button title="Move down" onClick={() => move(i, 1)}>
                  <ArrowDown />
                </button>
              )}
              <button
                title="Edit follow-up"
                onClick={() => {
                  change(item.text);
                  patch({ queueHeld: true });
                  edit(item.id);
                }}
              >
                <Pencil />
              </button>
              <button
                title="Remove follow-up"
                onClick={() =>
                  patch({
                    queue: queue.filter((q) => q.id !== item.id),
                    queueHeld: queue.length > 1 && t.queueHeld,
                  })
                }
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
