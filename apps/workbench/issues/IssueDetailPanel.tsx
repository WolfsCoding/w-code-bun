import { useEffect, useRef, useState } from "react";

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
import { ariaKey, commandOf } from "../../../packages/preferences/keys";
import type { State, Thread } from "../../../packages/protocol";
import {
  issueKey,
  issueName,
  issueRef,
  sameIssue,
  type IssueAction,
  type IssueDetail,
  type IssueRef,
} from "../../../packages/issues/types";
import { useWorkspace } from "../app/workspace";
import { age } from "../app/state";
import { RemoteMarkdown } from "../ui/RemoteMarkdown";
import { useDraftText, writeDraft } from "../pulls/drafts";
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
  return t.issues?.some((link) => sameIssue(link, d));
}
const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
function ThreadLinks({ state, change, select, d }: Links & { d: IssueDetail }) {
  const { project } = useWorkspace();
  const ref = useRef<HTMLDialogElement>(null);
  const [q, setQ] = useState("");
  const [only, setOnly] = useState(false);
  const count = state.threads.filter((t) => linked(t, d)).length;
  const rows = state.threads.filter(
    (t) => !t.side && (!only || linked(t, d)) && fold(t.title).includes(fold(q)),
  );
  function show(value: boolean) {
    setQ("");
    setOnly(value);
    ref.current?.showModal();
  }
  function toggle(t: Thread) {
    const { title, url } = d;
    const issues = linked(t, d)
      ? t.issues?.filter((link) => !sameIssue(link, d))
      : [...(t.issues ?? []), { ...issueRef({ ...d, project }), title, url }];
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
      <button aria-label="Link to thread" data-tip onClick={() => show(false)}>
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
                    data-tip="Unlink from thread"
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
const Body = (props: { text: string; save?: (text: string) => Promise<unknown> }) => (
  <RemoteMarkdown className="is-body" {...props} />
);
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
  submit: (text: string, from: string) => void;
  busy: boolean;
}) {
  // A refresh may bring another text while this one is being edited.
  const [from] = useState(value);
  const [draft, setDraft] = useState(value);
  const title = field === "title";
  return (
    <form
      className="is-edit"
      onSubmit={(e) => {
        e.preventDefault();
        submit(title ? draft.trim() : draft, from);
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
  const read = useRead(issueKey(issue), () => ws.call("issueDetail", issue));
  const { data: d, error } = read;
  const [editing, edit] = useState<"title" | "body" | null>(null);
  const [writing, setWriting] = useState(false);
  const [refused, refuse] = useState("");
  const [toCustomer, address] = useState(false);
  const drafts = "w-code-issue:" + issueKey(issue);
  const comment = useDraftText(drafts, "comment");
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
      if (!d || e.defaultPrevented || commandOf(e) !== "copyIssueLink") return;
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
  const busy = writing ? "write" : read.busy;
  const may = (kind: IssueAction["kind"]) => d.can.includes(kind);
  async function write(action: IssueAction) {
    if (busy) return;
    setWriting(true);
    refuse("");
    try {
      await ws.call("issueAction", issue, action);
      if (action.kind === "comment") {
        writeDraft(drafts, "comment", "");
        address(false);
      }
      if (action.kind === "edit") edit(null);
      void read.refresh();
      refresh();
    } catch (e) {
      refuse(e instanceof Error ? e.message : String(e));
    } finally {
      setWriting(false);
    }
  }
  function pick(kind: "labels" | "assignees", now: string[], name: string) {
    if (now.includes(name)) void write({ kind, add: [], remove: [name] });
    else void write({ kind, add: [name], remove: kind === "assignees" && d?.oneAssignee ? now : [] });
  }
  const timeline = [...d.events, ...d.comments].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  function post() {
    if (comment.trim()) void write({ kind: "comment", body: comment.trim(), toCustomer });
  }
  return (
    <>
      <div className="scroll fill">
        <div className="is-block">
          <div className="is-linehead row">
            <span className="clip">{d.key ? d.service : d.repository}</span>
            <a
              className="row"
              href={d.url}
              aria-label={"Open " + issueName(d) + " on " + d.service}
              target="_blank"
              rel="noopener noreferrer"
            >
              {issueName(d)}
              <ExternalLink />
            </a>
            <span className="fill" />
            {may("status") ? (
              <Pop
                label={"Issue state, " + d.status}
                disabled={!!busy}
                buttonClass="is-tool"
                trigger={
                  <>
                    <Glyph row={d} />
                    {d.status}
                    <ChevronDown />
                  </>
                }
              >
                {(close) =>
                  d.statuses.map((status) => (
                    <button
                      key={status.id}
                      aria-label={status.name}
                      onClick={() => {
                        void write({ kind: "status", status: status.id });
                        close();
                      }}
                    >
                      <Glyph row={status} />
                      {status.name}
                    </button>
                  ))
                }
              </Pop>
            ) : (
              <span className="row">
                <Glyph row={d} />
                {d.status}
              </span>
            )}
            <ThreadLinks d={d} {...links} />
            <button
              data-tip
              aria-keyshortcuts={ariaKey("copyIssueLink")}
              aria-label={copied || "Copy issue link"}
              onClick={copyLink}
            >
              {copied === "Copied" ? <Check /> : <Copy />}
            </button>
            <button
              data-tip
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
              submit={(text, from) => void write({ kind: "edit", field: "title", text, from })}
            />
          ) : (
            <div className="row">
              <h2 className="fill" dir="auto">
                {d.title}
              </h2>
              {may("edit") && (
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
            {!d.can.length && " · Read-only"}
          </div>
        </div>
        <details open>
          <summary>
            Description
            {may("edit") && editing !== "body" && (
              <button
                aria-label="Edit description"
                disabled={!!d.bodyLocked}
                data-tip={d.bodyLocked}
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
              submit={(text, from) => void write({ kind: "edit", field: "body", text, from })}
            />
          ) : (
            <Body
              text={d.body.trim() ? d.body : "_No description provided._"}
              save={
                may("edit") && !d.bodyLocked
                  ? async (text) => {
                      await ws.call("issueAction", issue, {
                        kind: "edit",
                        field: "body",
                        text,
                        from: d.body,
                      });
                      void read.refresh();
                    }
                  : undefined
              }
            />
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
              {may("labels") && (
                <Pop label="Change labels" disabled={!!busy} trigger={<Plus />}>
                  {(close) => (
                    <Candidates
                      scope={d}
                      kind="labels"
                      selected={d.labels.map((l) => l.name)}
                      onPick={(name) => {
                        pick(
                          "labels",
                          d.labels.map((l) => l.name),
                          name,
                        );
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
              {may("assignees") && (
                <Pop label="Change assignees" disabled={!!busy} trigger={<Plus />}>
                  {(close) => (
                    <Candidates
                      scope={d}
                      kind="assignees"
                      selected={d.assignees}
                      onPick={(name) => {
                        pick("assignees", d.assignees, name);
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
                  {item.internal && <span className="is-internal">Internal note</span>}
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
      {refused && (
        <div className="is-refused">
          <Failure message={refused} />
        </div>
      )}
      {may("comment") && (
        <form
          className="is-comment"
          onSubmit={(e) => {
            e.preventDefault();
            post();
          }}
        >
          <textarea
            rows={2}
            placeholder={
              !d.serviceDesk
                ? "Leave a comment"
                : toCustomer
                  ? "Reply to the customer"
                  : "Leave an internal note"
            }
            aria-label="Add a comment"
            value={comment}
            disabled={busy === "write"}
            onChange={(e) => writeDraft(drafts, "comment", e.target.value)}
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
          <div className="row">
            {d.serviceDesk && (
              <div className="is-audience row" role="group" aria-label="Who sees this comment">
                <button type="button" aria-pressed={!toCustomer} onClick={() => address(false)}>
                  Internal note
                </button>
                <button type="button" aria-pressed={toCustomer} onClick={() => address(true)}>
                  Reply to customer
                </button>
              </div>
            )}
            <button className="is-send" aria-label="Comment" disabled={!!busy || !comment.trim()}>
              <ArrowUp />
            </button>
          </div>
        </form>
      )}
    </>
  );
}
