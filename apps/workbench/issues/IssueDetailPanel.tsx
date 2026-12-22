import { useEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import {
  ArrowUp,
  Check,
  ChevronDown,
  Copy,
  ExternalLink,
  Link2,
  Link2Off,
  MessageSquare,
  PenLine,
  Plus,
  RefreshCw,
  Search,
  Tag,
  Users,
} from "lucide-react";
import type { State, Thread } from "../../../packages/protocol";
import type { IssueAction, IssueDetail, IssueRef } from "../../../packages/issues/types";
import { useWorkspace } from "../workspace";
import { age } from "../state";
import { Actor, Candidates, Failure, Glyph, Label, Pop, useRead } from "./common";

function relative(stamp: string) {
  const label = age(Date.parse(stamp));
  return label === "now" ? label : label + " ago";
}
type Links = {
  state: State;
  change: (patch: Partial<State>) => void;
  select: (id: string) => void;
};
function linked(t: Thread, d: IssueRef) {
  return t.issues?.some(
    (l) => l.repository.toLowerCase() === d.repository.toLowerCase() && l.number === d.number,
  );
}
const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
function ThreadLinks({ state, change, select, d }: Links & { d: IssueDetail }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [q, setQ] = useState("");
  const [only, setOnly] = useState(false);
  const count = state.threads.filter((t) => linked(t, d)).length;
  const rows = state.threads.filter((t) => (!only || linked(t, d)) && fold(t.title).includes(fold(q)));
  function show(value: boolean) {
    setQ("");
    setOnly(value);
    ref.current?.showModal();
  }
  function toggle(t: Thread) {
    const { repository, number, title, url } = d;
    const issues = linked(t, d)
      ? t.issues?.filter(
          (l) => l.number !== number || l.repository.toLowerCase() !== repository.toLowerCase(),
        )
      : [...(t.issues ?? []), { repository, number, title, url }];
    change({
      threads: state.threads.map((other) => (other.id === t.id ? { ...other, issues } : other)),
    });
    ref.current?.close();
  }
  return (
    <>
      {!!count && (
        <button
          aria-label={"Linked from " + count + (count === 1 ? " thread" : " threads")}
          onClick={() => show(true)}
        >
          <MessageSquare />
          {count}
        </button>
      )}
      <button aria-label="Link to thread" title="Link to thread" onClick={() => show(false)}>
        <Link2 />
      </button>
      <dialog
        ref={ref}
        aria-label="Link issue to a thread"
        className="is-picker popup"
        onClick={(e) => {
          if (e.target === ref.current) ref.current.close();
        }}
      >
        <div>
          <div className="is-search row">
            <Search />
            <input
              autoFocus
              aria-label="Search threads to link"
              placeholder="Search threads"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && rows.length) only ? select(rows[0].id) : toggle(rows[0]);
              }}
            />
          </div>
          <div className="scroll">
            {rows.map((t) => (
              <div key={t.id} className="row">
                <button className="fill" onClick={() => (only ? select(t.id) : toggle(t))}>
                  <MessageSquare />
                  <span className="clip">{t.title}</span>
                  {t.settled && <small>Settled</small>}
                  {linked(t, d) && <Check />}
                </button>
                {linked(t, d) && (
                  <button
                    aria-label={"Unlink from " + t.title}
                    title="Unlink from thread"
                    onClick={() => toggle(t)}
                  >
                    <Link2Off />
                  </button>
                )}
              </div>
            ))}
            {!rows.length && <p>No matching threads</p>}
          </div>
        </div>
      </dialog>
    </>
  );
}
function Body({ text }: { text: string }) {
  return (
    <div className="is-body">
      <Markdown
        skipHtml
        components={{
          img: ({ alt }) => <span>{alt}</span>,
          a: ({ children, href }) =>
            href && /^https?:\/\//i.test(href) ? (
              <a href={href} target="_blank" rel="noopener noreferrer">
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
function Editor({
  field,
  value,
  cancel,
  submit,
  busy,
}: {
  field: "title" | "body";
  value: string;
  cancel: () => void;
  submit: (value: string) => void;
  busy: boolean;
}) {
  const [draft, setDraft] = useState(value);
  const title = field === "title";
  return (
    <form
      className="is-edit"
      onSubmit={(e) => {
        e.preventDefault();
        submit(title ? draft.trim() : draft);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") cancel();
      }}
    >
      {title ? (
        <input
          autoFocus
          aria-label="Issue title"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
      ) : (
        <textarea
          autoFocus
          aria-label="Description"
          rows={8}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
      )}
      <div className="row">
        <button disabled={busy || (title && !draft.trim())}>Save</button>
        <button type="button" onClick={cancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
const reactions: Record<string, string> = {
  THUMBS_UP: "👍",
  THUMBS_DOWN: "👎",
  LAUGH: "😄",
  HOORAY: "🎉",
  CONFUSED: "😕",
  HEART: "❤️",
  ROCKET: "🚀",
  EYES: "👀",
};
export function IssueDetailPanel({
  issue,
  refresh,
  ...links
}: Links & { issue: IssueRef; refresh: () => void }) {
  const ws = useWorkspace();
  const read = useRead(issue.repository + issue.number, () => ws.call("issueDetail", issue));
  const { data: d, busy, error } = read;
  const [editing, edit] = useState<"title" | "body" | null>(null);
  const [comment, setComment] = useState("");
  const [copied, copy] = useState("");
  async function copyLink() {
    if (!d) return;
    try {
      await navigator.clipboard.writeText(d.url);
      copy("Copied");
    } catch {
      copy("Copy failed");
    }
  }
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (
        !d ||
        e.defaultPrevented ||
        !e.shiftKey ||
        !(e.ctrlKey || e.metaKey) ||
        e.altKey ||
        e.key.toLowerCase() !== "c"
      )
        return;
      if (
        !document.querySelector(".issues-page.is-split") ||
        document.querySelector("dialog[open],:popover-open,.overlay")
      )
        return;
      e.preventDefault();
      if (!e.repeat) void copyLink();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [d]);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => copy(""), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  if (!d)
    return (
      <div className="is-block">
        {error ? <Failure message={error} retry={read.refresh} /> : <p>Loading issue…</p>}
      </div>
    );
  const closed = d.state === "CLOSED";
  const writable = d.writable;
  function write(action: IssueAction) {
    if (busy || !writable) return;
    void read.run(async () => {
      const next = await ws.call("issueAction", issue, action);
      if ("comment" in action) setComment("");
      edit(null);
      refresh();
      return next;
    }, "write");
  }
  const timeline = [...d.events, ...d.comments].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  function post() {
    if (comment.trim()) write({ comment: comment.trim() });
  }
  return (
    <>
      <div className="scroll fill">
        <div className="is-block">
          <div className="is-linehead row">
            <span className="clip">{d.repository}</span>
            <a
              className="row"
              href={d.url}
              aria-label={"Open #" + d.number + " on GitHub"}
              target="_blank"
              rel="noopener noreferrer"
            >
              #{d.number}
              <ExternalLink />
            </a>
            <span className="fill" />
            {writable ? (
              <Pop
                label={"Issue state, " + (closed ? "Closed" : "Open")}
                disabled={!!busy}
                buttonClass="is-tool"
                trigger={
                  <>
                    <Glyph row={d} />
                    {closed ? "Closed" : "Open"}
                    <ChevronDown />
                  </>
                }
              >
                {(close) => (
                  <button
                    onClick={() => {
                      write({ state: closed ? "OPEN" : "CLOSED" });
                      close();
                    }}
                  >
                    {closed ? "Reopen issue" : "Close issue"}
                  </button>
                )}
              </Pop>
            ) : (
              <span className="row">
                <Glyph row={d} />
                {closed ? "Closed" : "Open"}
              </span>
            )}
            <ThreadLinks d={d} {...links} />
            <button
              title="Copy issue link (Ctrl+Shift+C)"
              aria-label={copied || "Copy issue link"}
              onClick={copyLink}
            >
              {copied === "Copied" ? <Check /> : <Copy />}
            </button>
            <button
              title="Refresh issue"
              aria-label="Refresh issue"
              disabled={busy === "write" || busy === "read"}
              onClick={read.refresh}
            >
              <RefreshCw className={busy === "read" ? "spin" : ""} />
            </button>
          </div>
          {copied === "Copy failed" && <Failure message={copied} />}
          {error && <Failure message={error} retry={read.refresh} />}
          {editing === "title" ? (
            <Editor
              field="title"
              value={d.title}
              busy={!!busy}
              cancel={() => edit(null)}
              submit={(title) => write({ title })}
            />
          ) : (
            <div className="row">
              <h2 className="fill" dir="auto">
                {d.title}
              </h2>
              {writable && (
                <button aria-label="Edit title" onClick={() => edit("title")}>
                  <PenLine />
                </button>
              )}
            </div>
          )}
          <div className="is-sub row">
            <Actor login={d.author} />
            opened {relative(d.createdAt)}
            {d.closedAt && " · closed " + relative(d.closedAt)}
            {!writable && " · Read-only"}
          </div>
        </div>
        <details open>
          <summary>
            Description
            {writable && editing !== "body" && (
              <button
                aria-label="Edit description"
                onClick={(e) => {
                  e.preventDefault();
                  e.currentTarget.closest("details")!.open = true;
                  edit("body");
                }}
              >
                <PenLine />
              </button>
            )}
          </summary>
          {editing === "body" ? (
            <Editor
              field="body"
              value={d.body}
              busy={!!busy}
              cancel={() => edit(null)}
              submit={(body) => write({ body })}
            />
          ) : (
            <Body text={d.body.trim() || "_No description provided._"} />
          )}
          <div className="is-reactions row">
            {d.reactions.map((r) => (
              <span key={r.content}>
                {reactions[r.content] ?? r.content} {r.count}
              </span>
            ))}
          </div>
        </details>
        <div className="is-block">
          <div className="is-prop row">
            <Tag />
            Labels
            <div className="row fill">
              {d.labels.length ? d.labels.map((l) => <Label key={l.name} label={l} />) : "None"}
              {writable && (
                <Pop label="Change labels" disabled={!!busy} trigger={<Plus />}>
                  {(close) => (
                    <Candidates
                      repository={d.repository}
                      kind="labels"
                      selected={d.labels.map((l) => l.name)}
                      onPick={(name, o) => {
                        write({
                          labels: d.labels.some((l) => l.name === name)
                            ? d.labels.filter((l) => l.name !== name)
                            : [...d.labels, o.labels.find((l) => l.name === name)!],
                        });
                        close();
                      }}
                    />
                  )}
                </Pop>
              )}
            </div>
          </div>
          <div className="is-prop row">
            <Users />
            Assignees
            <div className="row fill">
              {d.assignees.length ? d.assignees.map((a) => <Actor key={a} login={a} />) : "None"}
              {writable && (
                <Pop label="Change assignees" disabled={!!busy} trigger={<Plus />}>
                  {(close) => (
                    <Candidates
                      repository={d.repository}
                      kind="assignees"
                      selected={d.assignees}
                      onPick={(name) => {
                        write({
                          assignees: d.assignees.includes(name)
                            ? d.assignees.filter((a) => a !== name)
                            : [...d.assignees, name],
                        });
                        close();
                      }}
                    />
                  )}
                </Pop>
              )}
            </div>
          </div>
        </div>
        {!!d.pulls.length && (
          <details open>
            <summary>Linked pull requests</summary>
            {d.pulls.map((p) => (
              <a key={p.url} className="row" href={p.url} target="_blank" rel="noopener noreferrer">
                {p.title} #{p.number}
                <ExternalLink />
              </a>
            ))}
          </details>
        )}
        <details open>
          <summary>Activity{d.commentCount > 0 && " (" + d.commentCount + ")"}</summary>
          {d.older && (
            <button
              className="is-tool"
              disabled={!!busy}
              onClick={() =>
                read.run(async () => {
                  const older = await ws.call("issueComments", issue, d.older!);
                  return { ...d, older: older.older, comments: [...older.comments, ...d.comments] };
                }, "older")
              }
            >
              {busy === "older" ? "Loading…" : "Load older comments"}
            </button>
          )}
          {!timeline.length && <p>Nothing has happened here yet.</p>}
          {timeline.map((item) =>
            "body" in item ? (
              <article key={item.id}>
                <div className="row is-sub">
                  <Actor login={item.author} />
                  <a href={item.url} target="_blank" rel="noopener noreferrer">
                    {age(Date.parse(item.createdAt))}
                  </a>
                </div>
                <Body text={item.body} />
              </article>
            ) : (
              <div key={item.id} className="is-sub row">
                <Actor login={item.actor} />
                {item.text} · {age(Date.parse(item.createdAt))}
              </div>
            ),
          )}
        </details>
      </div>
      {writable && (
        <form
          className="is-comment"
          onSubmit={(e) => {
            e.preventDefault();
            post();
          }}
        >
          <textarea
            rows={2}
            placeholder="Leave a comment"
            aria-label="Add a comment"
            value={comment}
            disabled={busy === "write"}
            onChange={(e) => setComment(e.target.value)}
            onKeyDown={(e) => {
              if (
                (e.metaKey || e.ctrlKey) &&
                e.key === "Enter" &&
                !e.nativeEvent.isComposing &&
                !e.repeat &&
                !e.shiftKey
              ) {
                e.preventDefault();
                post();
              }
            }}
          />
          <button aria-label="Comment" disabled={!!busy || !comment.trim()}>
            <ArrowUp />
          </button>
        </form>
      )}
    </>
  );
}
