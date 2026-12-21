import { useEffect, useRef, useState, memo } from "react";
import Markdown from "react-markdown";
import {
  GitFork,
  LoaderCircle,
  Paperclip,
  ArrowUp,
  Square,
  Ellipsis,
  ShieldCheck,
  ShieldOff,
  GitCompareArrows,
  X,
  FileCode,
  ChevronDown,
  ArchiveRestore,
} from "lucide-react";
import { nameOf } from "./state";
import type { Info, Thread, Provider } from "../../packages/protocol";

export const names = { claude: "Claude Code", codex: "Codex" };
export function Badge({ name }: { name: string }) {
  return <span className="badge">{(name[0] + name.slice(-1)).toUpperCase()}</span>;
}
function Logo({ id }: { id: Provider }) {
  return <img className="provider" alt={names[id]} src={"/" + id + ".svg"} />;
}
type Common = { info: Info; thread: Thread; status: Record<string, string>; menu: () => void };
const Message = memo(function Message({ role, text }: { role: string; text: string }) {
  if (role !== "assistant") return <div className={role}>{text}</div>;
  return (
    <div className="answer">
      <Markdown skipHtml components={{ a: ({ children }) => <span>{children}</span>, img: () => null }}>
        {text}
      </Markdown>
    </div>
  );
});
type ChatProps = Common & {
  menuOpen?: boolean;
  patch: (p: Partial<Thread>) => void;
  send: (compare: boolean, attachment: boolean) => void;
  cancel: () => void;
  fork: () => void;
  openParent: () => void;
  fileReady: boolean;
};
export function Chat({
  info,
  thread: t,
  status,
  patch,
  send,
  cancel,
  menu,
  menuOpen = false,
  fork,
  openParent,
  fileReady,
}: ChatProps) {
  const [modelPicker, pick] = useState(false);
  const [attach, setAttach] = useState(false);
  const log = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const pinned = useRef(true);
  const busy = status[t.id];
  const valid = t.draft.trim() && info.providers[t.provider];
  const sendNow = (compare = false) => {
    if (!valid || busy) return;
    send(compare, attach && fileReady);
    setAttach(false);
  };
  useEffect(() => {
    const el = log.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [t.messages, busy]);
  useEffect(() => {
    setAttach(false);
  }, [t.active]);
  useEffect(() => {
    if (!modelPicker) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") pick(false);
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [modelPicker]);
  const models =
    t.provider === "codex"
      ? ["gpt-6.3-astra", "gpt-6.2-sol"]
      : ["claude-opus-5-5", "claude-fable-5-2", "claude-sonnet-5-5"];
  return (
    <>
      <div className="row chat-head">
        <Badge name={info.name} />
        <span className="clip project">{info.name}</span>
        <span className="slash">/</span>
        <strong className="clip fill">{t.title}</strong>
        <button title="Thread actions" aria-haspopup="menu" aria-expanded={menuOpen} onClick={menu}>
          <Ellipsis />
        </button>
        <button title="Fork thread with context" onClick={fork}>
          <GitFork />
        </button>
      </div>
      {t.parent && (
        <button className="parent" onClick={openParent}>
          <GitFork />
          Go to parent thread
        </button>
      )}
      <section
        className="log scroll fill"
        ref={log}
        onScroll={(e) => {
          const el = e.currentTarget;
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 70;
        }}
      >
        {t.messages.length === 0 && (
          <div className="chat-empty">
            <img src="/mark.svg" alt="" />
            <strong>What should we work on?</strong>
            {["Explain this project", "Review the latest changes", "Plan a new feature"].map((item) => (
              <button
                key={item}
                onClick={() => {
                  patch({ draft: item + " " });
                  input.current?.focus();
                }}
              >
                {item}
              </button>
            ))}
          </div>
        )}
        {t.messages.map((m, i) => (
          <Message key={i} {...m} />
        ))}
        {busy && (
          <div className="row working">
            <LoaderCircle className="spin" />
            {busy}
          </div>
        )}
      </section>
      {t.settled ? (
        <button className="restore" onClick={() => patch({ settled: false })}>
          <ArchiveRestore />
          Restore thread
        </button>
      ) : (
        <div className="compose-area">
          {!info.providers[t.provider] && (
            <p className="warning">
              {names[t.provider]} CLI not found. Install it or select another provider.
            </p>
          )}
          <div className="composer">
            {attach && fileReady && (
              <button className="attached" title="Remove attachment" onClick={() => setAttach(false)}>
                <FileCode />
                {nameOf(t.active)}
                <X />
              </button>
            )}
            <textarea
              ref={input}
              rows={2}
              placeholder="Ask anything. Attach the active file for context"
              aria-label="Message agent"
              value={t.draft}
              onChange={(e) => patch({ draft: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  sendNow();
                }
              }}
            />
            <div className="row compose-tools">
              <button
                title="Attach active editor contents"
                disabled={!fileReady}
                className={attach ? "selected" : ""}
                onClick={() => setAttach(!attach)}
              >
                <Paperclip />
              </button>
              <button
                title="Ask both agents in parallel (read-only)"
                disabled={!valid || !!busy || !info.providers.claude || !info.providers.codex}
                onClick={() => sendNow(true)}
              >
                <GitCompareArrows />
              </button>
              <span className="fill" />
              <button
                className="model"
                title="Select agent and model"
                disabled={!!busy}
                onClick={() => pick(!modelPicker)}
              >
                <Logo id={t.provider} />
                <span className="clip">
                  {t.model || names[t.provider]}
                  {t.effort ? " · " + t.effort : ""}
                </span>
                <ChevronDown />
              </button>
              {busy ? (
                <button className="submit" title="Stop agent" onClick={cancel}>
                  <Square fill="currentColor" />
                </button>
              ) : (
                <button
                  className="submit"
                  title="Send message"
                  disabled={!valid}
                  onClick={() => sendNow()}
                >
                  <ArrowUp />
                </button>
              )}
            </div>
            {modelPicker && (
              <>
                <div className="scrim" onClick={() => pick(false)} />
                <div className="picker popup">
                  {(["codex", "claude"] as const).map((provider) => (
                    <button
                      key={provider}
                      className={t.provider === provider ? "item selected" : "item"}
                      onClick={() => {
                        if (provider !== t.provider)
                          patch({ provider, model: "", sessionId: undefined });
                      }}
                    >
                      <Logo id={provider} />
                      {names[provider]}
                      <small>{info.providers[provider] ? "" : "Not installed"}</small>
                    </button>
                  ))}
                  <div className="rule" />
                  {["", ...models].map((model) => (
                    <button
                      key={model}
                      className={"item " + (t.model === model ? "selected" : "")}
                      onClick={() => {
                        patch({ model });
                        pick(false);
                      }}
                    >
                      {model || "CLI default"}
                    </button>
                  ))}
                  <label className="effort">
                    Reasoning{" "}
                    <select
                      aria-label="Reasoning effort"
                      value={t.effort || ""}
                      onChange={(e) =>
                        patch({ effort: (e.target.value || undefined) as Thread["effort"] })
                      }
                    >
                      <option value="">Default</option>
                      <option value="low">Low</option>
                      <option value="medium">Medium</option>
                      <option value="high">High</option>
                    </select>
                  </label>
                  <input
                    aria-label="Custom model"
                    placeholder="Custom model ID · Enter"
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        patch({ model: e.currentTarget.value.trim() });
                        pick(false);
                      }
                    }}
                  />
                </div>
              </>
            )}
          </div>
          <div className="row access">
            <button
              title="Toggle project write access"
              disabled={!!busy}
              onClick={() =>
                patch({
                  access: t.access === "read-only" ? "workspace-write" : "read-only",
                  sessionId: undefined,
                })
              }
            >
              {t.access === "read-only" ? (
                <>
                  <ShieldCheck />
                  Read only
                </>
              ) : (
                <>
                  <ShieldOff />
                  Workspace write
                </>
              )}
            </button>
          </div>
        </div>
      )}
    </>
  );
}
