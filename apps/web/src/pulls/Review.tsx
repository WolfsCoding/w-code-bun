import { useState, type FormEvent, type ReactNode } from "react";
import {
  CircleCheck,
  CircleDashed,
  Ellipsis,
  MessageSquareDiff,
  Pencil,
  Trash2,
  X,
} from "@w-code/icons";
import type { LinePlace, PullComment, PullDetail, PullThread, ReviewVerdict } from "@w-code/pulls/model";
import type { Act } from "./Actions";
import type { PreferencePatch } from "@w-code/preferences";
import { usePreferences } from "../settings/context";
import { Radio } from "../ui/Checkbox";
import { ConfirmDialog, Modal } from "../ui/dialogs";
import { RemoteMarkdown } from "../ui/RemoteMarkdown";
import { TextArea } from "../ui/TextField";
import { Menu, Person, Signal, Time } from "./Controls";
import { RemarkTools } from "./Handoff";
import { ReactionBar } from "./Reactions";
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
import { lineNumbers } from "./lines";

export const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

export const Content = (props: { text: string; save?: (text: string) => Promise<unknown> }) => (
  <RemoteMarkdown className="pr-markdown" {...props} />
);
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
  hint,
  submit,
  send,
  also,
  cancel,
}: {
  draft: string;
  /** Where its text is kept. */
  name: string;
  label: string;
  hint?: ReactNode;
  submit: string;
  send: (body: string) => unknown;
  /** A second way to use the text. */
  also?: { label: string; run: (body: string) => unknown };
  /** Given when it was opened by a click, which also focuses it. */
  cancel?: () => void;
}) {
  const text = useDraftText(draft, name);
  const [busy, setBusy] = useState(false);
  const [refused, refuse] = useState("");
  async function post(send: (body: string) => unknown) {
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
        post(send);
      }}
    >
      <TextArea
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
            post(send);
          }
          if (e.key === "Escape") {
            // Unclaimed, it would leave the pull request.
            e.preventDefault();
            cancel ? cancel() : e.currentTarget.blur();
          }
        }}
      />
      {hint}
      <Refused>{refused}</Refused>
      <div className="pr-buttons">
        {cancel && (
          <button type="button" className="pr-button" onClick={cancel}>
            Cancel
          </button>
        )}
        {also && (
          <button
            type="button"
            className="pr-button"
            disabled={busy || !text.trim()}
            onClick={() => post(also.run)}
          >
            {also.label}
          </button>
        )}
        <button type="submit" className="pr-button pr-primary" disabled={busy || !text.trim()}>
          {submit}
        </button>
      </div>
    </form>
  );
}

function Remark({
  item,
  draft,
  act,
  state,
  tools,
}: {
  item: PullComment;
  draft: string;
  act: Act;
  state?: ReactNode;
  tools?: ReactNode;
}) {
  const name = "edit:" + item.id;
  const [editing, edit] = useState(() => !!draftText(draft, name));
  const [asking, ask] = useState(false);
  return (
    <>
      <div className="pr-line">
        <Person name={item.author} />
        <Time date={item.date} />
        {state}
        <span className="fill" />
        {tools}
        {(item.canEdit || item.canDelete) && !editing && (
          <Menu title="Comment actions" button={<Ellipsis />} className="pr-text-button">
            {item.canEdit && (
              <button
                className="item"
                onClick={() => {
                  writeDraft(draft, name, item.body);
                  edit(true);
                }}
              >
                <Pencil />
                Edit
              </button>
            )}
            {item.canDelete && (
              <button className="item pr-bad" onClick={() => ask(true)}>
                <Trash2 />
                Delete…
              </button>
            )}
          </Menu>
        )}
      </div>
      {editing ? (
        <Composer
          draft={draft}
          name={name}
          label="Edit comment"
          submit="Save"
          send={(body) =>
            body === item.body || act({ kind: "editComment", comment: item.id, body, from: item.body })
          }
          cancel={() => {
            writeDraft(draft, name, "");
            edit(false);
          }}
        />
      ) : (
        item.body && (
          <Content
            text={item.body}
            save={
              item.canEdit
                ? (body) => act({ kind: "editComment", comment: item.id, body, from: item.body })
                : undefined
            }
          />
        )
      )}
      <ReactionBar subject={item.id} />
      {asking && (
        <ConfirmDialog
          dialog={{
            title: "Delete this comment?",
            description: "It is removed for everyone and cannot be restored.",
            confirmLabel: "Delete comment",
            destructive: true,
            initialFocus: "cancel",
            onConfirm: () => act({ kind: "deleteComment", comment: item.id }),
          }}
          close={() => ask(false)}
        />
      )}
    </>
  );
}
function Place({ path, ...lines }: { path: string; line?: number; start?: LinePlace }) {
  return (
    <code className="clip" data-tip={path}>
      {path}
      {lines.line && ":" + lineNumbers(lines)}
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
      aria-label={"Conversation on " + thread.path + (thread.line ? ":" + lineNumbers(thread) : "")}
    >
      <div className="pr-line">
        <button className="pr-text-button" aria-expanded={open} onClick={() => toggle(!open)}>
          {resolved ? <CircleCheck className="pr-good" /> : <CircleDashed />}
          {resolved ? "Resolved" : "Open"} · {comments.length + (thread.partial ? "+" : "")}{" "}
          {comments.length === 1 ? "comment" : "comments"}
        </button>
        {located ? <Place {...thread} /> : thread.start && <span>Lines {lineNumbers(thread)}</span>}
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
      {open &&
        comments.map((comment) => <Remark key={comment.id} item={comment} draft={draft} act={act} />)}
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
      aria-label={"Pending comment on " + line.path + ":" + lineNumbers(line)}
    >
      <div className="pr-line">
        <span className="pr-pending">Pending</span>
        {located ? <Place {...line} /> : line.start && <span>Lines {lineNumbers(line)}</span>}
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

export function Timeline({
  item,
  act,
  save,
}: {
  item: PullDetail;
  act: Act;
  save: (change: PreferencePatch) => void;
}) {
  const draft = draftKey(item);
  const newest = !usePreferences().pullsOldestFirst;
  const entries = [
    // GitHub wraps line comments in a review without a text. The conversations stand for it.
    ...item.events
      .filter((event) => event.body || event.state !== "COMMENTED")
      .map((event) => ({
        date: event.date,
        view: (
          <div className="pr-comment" key={event.id}>
            <Remark
              item={event}
              draft={draft}
              act={act}
              state={event.state && <Signal value={event.state} />}
              tools={event.body.trim() && <RemarkTools finding={{ kind: "remark", remark: event }} />}
            />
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
          also={
            item.can.includes("close")
              ? { label: "Close with comment", run: (comment) => act({ kind: "close", comment }) }
              : item.can.includes("reopen")
                ? { label: "Reopen with comment", run: (comment) => act({ kind: "reopen", comment }) }
                : undefined
          }
        />
      )}
      {entries.length ? (
        <button className="pr-order" onClick={() => save({ pullsOldestFirst: newest })}>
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
          <TextArea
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
              <Radio name="verdict" checked={value === verdict} onChange={() => pick(value)} />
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
