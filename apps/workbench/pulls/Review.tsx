import { useState, type FormEvent, type ReactNode } from "react";
import Markdown from "react-markdown";
import { CircleCheck, CircleDashed, MessageSquareDiff, X } from "lucide-react";
import type { PullComment, PullDetail, PullThread, ReviewVerdict } from "../../../packages/pulls/model";
import type { Act } from "./Actions";
import { Modal } from "../ui/dialogs";
import { Person, Signal, Time } from "./Controls";
import { RemarkTools } from "./Handoff";
import {
  clearReview,
  draftKey,
  draftText,
  removeLine,
  useDraftText,
  usePending,
  writeDraft,
  type DraftLine,
} from "./drafts";

export const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function Content({ text }: { text: string }) {
  return (
    <div className="pr-markdown">
      <Markdown
        skipHtml
        components={{
          img: ({ alt }) => <span>{alt}</span>,
          a: ({ href, children }) =>
            href?.startsWith("https://") ? (
              <a href={href} target="_blank" rel="noreferrer">
                {children}
              </a>
            ) : (
              <span>{children}</span>
            ),
        }}
      >
        {text}
      </Markdown>
    </div>
  );
}
export function Refused({ children }: { children: string }) {
  return (
    children && (
      <p className="pr-refused" role="alert">
        {children}
      </p>
    )
  );
}

/** A comment field that keeps its text until it was sent, and shows why it was not. */
export function Composer({
  draft,
  name,
  label,
  submit,
  send,
  chat,
  cancel,
}: {
  draft: string;
  /** Where its text is kept. */
  name: string;
  label: string;
  submit: string;
  send: (body: string) => unknown;
  /** Adds it to the message in the selected thread instead. */
  chat?: (body: string) => void;
  /** Given when it was opened by a click, which also focuses it. */
  cancel?: () => void;
}) {
  const text = useDraftText(draft, name);
  const [busy, setBusy] = useState(false);
  const [refused, refuse] = useState("");
  async function post() {
    if (busy || !text.trim()) return;
    setBusy(true);
    refuse("");
    try {
      await send(text.trim());
      writeDraft(draft, name, "");
      cancel?.();
    } catch (error) {
      refuse(reason(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className="pr-composer"
      aria-busy={busy}
      onSubmit={(e) => {
        e.preventDefault();
        post();
      }}
    >
      <textarea
        aria-label={label}
        placeholder={label}
        autoFocus={!!cancel}
        readOnly={busy}
        value={text}
        onChange={(e) => writeDraft(draft, name, e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            post();
          }
          if (e.key === "Escape") {
            // Unclaimed, it would leave the pull request.
            e.preventDefault();
            cancel ? cancel() : e.currentTarget.blur();
          }
        }}
      />
      <Refused>{refused}</Refused>
      <div className="pr-buttons">
        {cancel && (
          <button type="button" className="pr-button" onClick={cancel}>
            Cancel
          </button>
        )}
        {chat && (
          <button
            type="button"
            className="pr-button"
            disabled={busy || !text.trim()}
            onClick={() => {
              chat(text.trim());
              writeDraft(draft, name, "");
              cancel?.();
            }}
          >
            Add to chat
          </button>
        )}
        <button type="submit" className="pr-button pr-primary" disabled={busy || !text.trim()}>
          {submit}
        </button>
      </div>
    </form>
  );
}

function Remark({ item, children }: { item: PullComment; children?: ReactNode }) {
  return (
    <>
      <div className="pr-line">
        <Person name={item.author} />
        <Time date={item.date} />
        {children}
      </div>
      {item.body && <Content text={item.body} />}
    </>
  );
}
function Place({ path, line }: { path: string; line?: number }) {
  return (
    <code className="clip" data-tip={path}>
      {path}
      {line && ":" + line}
    </code>
  );
}

export function ThreadCard({
  thread,
  draft,
  act,
  located = false,
}: {
  thread: PullThread;
  draft: string;
  act: Act;
  /** Names the line, where no diff shows it. */
  located?: boolean;
}) {
  const [open, toggle] = useState(!thread.resolved);
  const [replying, reply] = useState(() => !!draftText(draft, thread.id));
  const [busy, setBusy] = useState(false);
  const [refused, refuse] = useState("");
  const { comments, resolved } = thread;
  async function resolve() {
    setBusy(true);
    refuse("");
    try {
      await act({ kind: "resolve", thread: thread.id, resolved: !resolved });
      toggle(resolved);
    } catch (error) {
      refuse(reason(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      className="pr-comment pr-thread"
      aria-label={"Conversation on " + thread.path + (thread.line ? ":" + thread.line : "")}
    >
      <div className="pr-line">
        <button className="pr-text-button" aria-expanded={open} onClick={() => toggle(!open)}>
          {resolved ? <CircleCheck className="pr-good" /> : <CircleDashed />}
          {resolved ? "Resolved" : "Open"} · {comments.length + (thread.partial ? "+" : "")}{" "}
          {comments.length === 1 ? "comment" : "comments"}
        </button>
        {located && <Place {...thread} />}
        {thread.outdated && <span>Outdated</span>}
        <span className="fill" />
        <RemarkTools finding={{ kind: "thread", thread }} />
        {thread.canResolve && (
          <button className="pr-text-button" disabled={busy} onClick={resolve}>
            {resolved ? "Unresolve" : "Resolve"}
          </button>
        )}
      </div>
      <Refused>{refused}</Refused>
      {open && comments.map((comment) => <Remark key={comment.id} item={comment} />)}
      {open &&
        thread.canReply &&
        (replying ? (
          <Composer
            draft={draft}
            name={thread.id}
            label="Reply to this conversation"
            submit="Reply"
            send={(body) => act({ kind: "reply", thread: thread.id, body })}
            cancel={() => reply(false)}
          />
        ) : (
          <button className="pr-text-button pr-reply" onClick={() => reply(true)}>
            Reply
          </button>
        ))}
    </section>
  );
}

export function PendingLine({
  line,
  draft,
  located = false,
}: {
  line: DraftLine;
  draft: string;
  located?: boolean;
}) {
  return (
    <section
      className="pr-comment pr-thread"
      aria-label={"Pending comment on " + line.path + ":" + line.line}
    >
      <div className="pr-line">
        <span className="pr-pending">Pending</span>
        {located && <Place {...line} />}
        <span className="fill" />
        <button
          type="button"
          className="pr-text-button"
          data-tip
          aria-label="Remove comment"
          onClick={() => removeLine(draft, line.id)}
        >
          <X />
        </button>
      </div>
      <Content text={line.body} />
    </section>
  );
}

export function Timeline({ item, act }: { item: PullDetail; act: Act }) {
  const draft = draftKey(item);
  const [newest, order] = useState(true);
  const entries = [
    // GitHub wraps line comments in a review without a text. The conversations stand for it.
    ...item.events
      .filter((event) => event.body || event.state !== "COMMENTED")
      .map((event) => ({
        date: event.date,
        view: (
          <div className="pr-comment" key={event.id}>
            <Remark item={event}>
              {event.state && <Signal value={event.state} />}
              <span className="fill" />
              {event.body.trim() && <RemarkTools finding={{ kind: "remark", remark: event }} />}
            </Remark>
          </div>
        ),
      })),
    ...item.threads.map((thread) => ({
      date: thread.comments.at(-1)!.date,
      view: <ThreadCard key={thread.id} thread={thread} draft={draft} act={act} located />,
    })),
  ].sort((a, b) => (newest ? b.date.localeCompare(a.date) : a.date.localeCompare(b.date)));
  return (
    <div className="pr-timeline">
      {item.can.includes("comment") && (
        <Composer
          draft={draft}
          name="comment"
          label="Leave a comment"
          submit="Comment"
          send={(body) => act({ kind: "comment", body })}
        />
      )}
      {entries.length ? (
        <button className="pr-order" onClick={() => order(!newest)}>
          {newest ? "Newest first" : "Oldest first"}
        </button>
      ) : (
        <div className="pr-status">No comments or reviews yet.</div>
      )}
      {item.partial && (
        <small>Showing recent activity. Open {item.service} for the full conversation.</small>
      )}
      {entries.map((entry) => entry.view)}
    </div>
  );
}

const verdictLabels: Record<ReviewVerdict, [label: string, hint: string]> = {
  comment: ["Comment", "Leave feedback without a verdict."],
  approve: ["Approve", "Say that it can be merged."],
  "request changes": ["Request changes", "Say what has to change before it is merged."],
};

/** Opens the review, the one place that sends the pending line comments. */
export function ReviewButton({ item, act }: { item: PullDetail; act: Act }) {
  const [open, show] = useState(false);
  const count = usePending(draftKey(item)).lines.length;
  if (!item.can.includes("review") || (item.state !== "open" && !count && !open)) return null;
  return (
    <>
      <button className="pr-button" onClick={() => show(true)}>
        <MessageSquareDiff />
        {"Review" + (count ? " · " + count : "")}
      </button>
      {open && <ReviewDialog item={item} act={act} close={() => show(false)} />}
    </>
  );
}
function ReviewDialog({ item, act, close }: { item: PullDetail; act: Act; close: () => void }) {
  const draft = draftKey(item);
  const pending = usePending(draft);
  const body = useDraftText(draft, "summary");
  const [picked, pick] = useState<ReviewVerdict>("comment");
  const [busy, setBusy] = useState(false);
  const [refused, refuse] = useState("");
  const verdict = item.verdicts.includes(picked) ? picked : item.verdicts[0];
  const { lines } = pending;
  // Line comments fit only the commit they were written on.
  const sha = (lines.length && pending.sha) || item.sha;
  const ready = verdict === "approve" || !!body.trim() || !!lines.length;
  async function send(e: FormEvent) {
    e.preventDefault();
    if (busy || !ready) return;
    setBusy(true);
    refuse("");
    try {
      const comments = lines.map(({ id: _, ...line }) => line);
      await act({ kind: "review", sha, verdict, body, comments });
      clearReview(draft);
      close();
    } catch (error) {
      setBusy(false);
      refuse(reason(error));
    }
  }
  return (
    <Modal label={"Review #" + item.number} dismissable={false} close={() => !busy && close()}>
      <form className="pr-review" aria-busy={busy} onSubmit={send}>
        <h2>Review #{item.number}</h2>
        {sha !== item.sha && (
          <p className="pr-pending">
            Your comments are on commit {sha.slice(0, 7)}. There are newer commits now, and this review
            is for the earlier one.
          </p>
        )}
        <div className="pr-composer">
          <textarea
            aria-label="Review summary"
            placeholder={
              ready ? "Summarize your review (optional)" : "Summarize your review or add line comments"
            }
            data-initial-focus
            readOnly={busy}
            value={body}
            onChange={(e) => writeDraft(draft, "summary", e.target.value)}
          />
        </div>
        <fieldset disabled={busy} aria-label="Verdict">
          {item.verdicts.map((value) => (
            <label key={value}>
              <input
                type="radio"
                name="verdict"
                checked={value === verdict}
                onChange={() => pick(value)}
              />
              {verdictLabels[value][0]}
              <small>{verdictLabels[value][1]}</small>
            </label>
          ))}
        </fieldset>
        {lines.map((line) => (
          <PendingLine key={line.id} line={line} draft={draft} located />
        ))}
        <Refused>{refused}</Refused>
        <div className="pr-buttons">
          <button type="button" className="pr-button" disabled={busy} onClick={close}>
            Cancel
          </button>
          <button type="submit" className="pr-button pr-primary" disabled={busy || !ready}>
            {busy ? "Submitting…" : "Submit review"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
