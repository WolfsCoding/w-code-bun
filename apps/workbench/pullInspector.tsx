import { useEffect, useRef, useState, type ReactNode } from "react";
import Markdown from "react-markdown";
import {
  ArrowLeft,
  Check,
  ChevronRight,
  ExternalLink,
  FileDiff,
  Link,
  MessagesSquare,
  RefreshCw,
  Tag,
  Users,
  X,
} from "lucide-react";
import {
  linkOf,
  samePull,
  type PullDetail,
  type PullFile,
  type PullRef,
} from "../../packages/pulls/model";
import type { PullProps } from "./pulls";
import { PullActions, type Act } from "./pullActions";
import { Changes, Failure, Glyph, Labels, Menu, Person, Signal, Time } from "./pullControls";
import { useWorkspace } from "./workspace";
import { usePreferences } from "./settings/context";

function Content({ text }: { text: string }) {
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
function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="pr-section" open>
      <summary>
        {title}
        <ChevronRight />
      </summary>
      {children}
    </details>
  );
}
function Summary({ item }: { item: PullDetail }) {
  const reviewers = [
    ...new Set([...item.requested, ...item.events.filter((e) => e.state).map((e) => e.author)]),
  ];
  return (
    <div className="pr-summary">
      <div className="pr-property">
        <span>
          <Users />
          Reviewers
        </span>
        <span>
          {reviewers.map((name) => (
            <Person key={name} name={name} />
          ))}
          {item.review ? <Signal value={item.review} /> : !reviewers.length && "None"}
        </span>
      </div>
      <div className="pr-property">
        <span>
          <Tag />
          Labels
        </span>
        <span>{item.labels.length ? <Labels labels={item.labels} /> : "None"}</span>
      </div>
      {!!item.assignees.length && (
        <div className="pr-property">
          <span>
            <Users />
            Assignees
          </span>
          <span>
            {item.assignees.map((name) => (
              <Person key={name} name={name} />
            ))}
          </span>
        </div>
      )}
      <Section title="Description">
        {item.body ? <Content text={item.body} /> : <small>No description provided.</small>}
      </Section>
      <Section title={"Checks" + (item.runs.length ? " · " + item.runs.length : "")}>
        {!item.runs.length && (
          <small>{item.checks ? "No check details available." : "No checks reported."}</small>
        )}
        {item.runs.map((run, i) => (
          <div className="pr-run" key={i}>
            {run.url ? (
              <a className="clip" href={run.url} target="_blank" rel="noreferrer">
                {run.name} <ExternalLink />
              </a>
            ) : (
              <span className="clip">{run.name}</span>
            )}
            <Signal value={run.state} run />
          </div>
        ))}
        {item.partialChecks && (
          <small>Showing the first 100 checks. Open GitHub to see all checks.</small>
        )}
      </Section>
    </div>
  );
}
function Timeline({ item }: { item: PullDetail }) {
  const [newest, order] = useState(true);
  if (!item.events.length) return <div className="pr-status">No comments or reviews yet.</div>;
  return (
    <div className="pr-timeline">
      <button onClick={() => order(!newest)}>{newest ? "Newest first" : "Oldest first"}</button>
      {item.partial && <small>Showing recent activity. Open GitHub for the full conversation.</small>}
      {(newest ? item.events : [...item.events].reverse()).map((event, i) => (
        <div className="pr-comment" key={i}>
          <div className="pr-line">
            <Person name={event.author} />
            <Time date={event.date} />
            {event.state && <Signal value={event.state} />}
          </div>
          {event.location && (
            <div className="pr-line">
              <code>{event.location}</code> · {event.resolved ? "Resolved" : "Unresolved"}
            </div>
          )}
          {event.body && <Content text={event.body} />}
        </div>
      ))}
    </div>
  );
}
function Files({ item }: { item: PullDetail }) {
  const ws = useWorkspace();
  const [files, append] = useState<PullFile[]>([]);
  const [page, load] = useState({ number: 1 });
  const [loading, busy] = useState(true);
  const [error, fail] = useState("");
  const [end, done] = useState(false);
  const { diffFiles } = usePreferences();
  useEffect(() => {
    let current = true;
    busy(true);
    fail("");
    ws.call("pullFiles", { repository: item.repository, number: item.number }, page.number)
      .then((rows) => {
        if (!current) return;
        append((prev) => [...prev, ...rows]);
        done(rows.length < 30 || page.number === 100);
      })
      .catch((e) => {
        if (current) fail(e.message);
      })
      .finally(() => {
        if (current) busy(false);
      });
    return () => {
      current = false;
    };
  }, [page, item.repository, item.number]);
  return (
    <div className="pr-files">
      {files.map((file) => (
        <details open={diffFiles === "expanded"} key={file.filename}>
          <summary>
            {file.filename} <Changes item={file} />
          </summary>
          {file.patch ? (
            <pre className="scroll">
              {file.patch.split("\n").map((line, i) => (
                <span
                  key={i}
                  className={
                    line.startsWith("@@")
                      ? "pr-hunk"
                      : line[0] === "+"
                        ? "pr-add"
                        : line[0] === "-"
                          ? "pr-del"
                          : ""
                  }
                >
                  {line}
                  {"\n"}
                </span>
              ))}
            </pre>
          ) : (
            <small>Patch unavailable. Open GitHub to view the file.</small>
          )}
        </details>
      ))}
      {loading ? (
        <div className="pr-status">Loading files…</div>
      ) : error ? (
        <Failure message={error} retry={() => load({ ...page })} />
      ) : (
        files.length < item.changedFiles &&
        (end ? (
          <small>Only part of this diff is available. Open GitHub for all files.</small>
        ) : (
          <button className="pr-more" onClick={() => load({ number: page.number + 1 })}>
            Load More
          </button>
        ))
      )}
    </div>
  );
}

function ThreadActions({ item, props }: { item: PullDetail; props: PullProps }) {
  const { thread, state, patch, select, draft } = props;
  const [search, filter] = useState("");
  const linked = state.threads.filter((t) => t.pullRequests?.some((link) => samePull(link, item)));
  const choices = [thread, ...state.threads.filter((t) => t !== thread)].filter((t) =>
    t.title.toLowerCase().includes(search.toLowerCase()),
  );
  function toggle(id: string) {
    patch((t) => {
      const links = t.pullRequests ?? [];
      return {
        pullRequests: links.some((link) => samePull(link, item))
          ? links.filter((link) => !samePull(link, item))
          : [...links, linkOf(item)],
      };
    }, id);
  }
  const actions = [
    ["Explain this PR", "Explain the proposed changes, rationale, tradeoffs, and any risks."],
    [
      "Review this PR",
      "Review the changes for regressions and missing tests. Report findings with file and line references.",
    ],
    ["Investigate failing checks", "Investigate failing checks and suggest fixes."],
    ["Address review feedback", "Summarize unresolved review feedback and propose fixes."],
  ];
  return (
    <Menu
      title="Manage in Thread"
      button={
        <>
          <MessagesSquare />
          <span>Manage in Thread</span>
          {linked.length || ""}
        </>
      }
    >
      <div className="pr-caption">Link to thread</div>
      <input
        aria-label="Find thread"
        placeholder="Find thread"
        value={search}
        onChange={(e) => filter(e.target.value)}
      />
      <div className="scroll pr-choices">
        {choices.map((t) => (
          <button
            className="item"
            key={t.id}
            aria-pressed={linked.includes(t)}
            onClick={() => toggle(t.id)}
          >
            {linked.includes(t) ? <Check /> : <Link />}
            <span className="clip">{t.title}</span>
            <small>{t === thread ? "Current" : ""}</small>
          </button>
        ))}
        {!choices.length && <p>No matching threads</p>}
      </div>
      {!!linked.length && <div className="pr-caption">Open linked thread</div>}
      {linked.map((t) => (
        <button className="item" key={t.id} onClick={() => select(t.id)}>
          <MessagesSquare />
          {t.title}
        </button>
      ))}
      <div className="pr-caption">Draft in new thread</div>
      {actions.map(([label, action]) => (
        <button
          key={label}
          className="item"
          onClick={() =>
            draft(
              linkOf(item),
              action +
                "\n\n" +
                item.url +
                " (head " +
                item.sha +
                ")\nKeep this review read-only. Do not post or change anything remotely.",
            )
          }
        >
          {label}
        </button>
      ))}
    </Menu>
  );
}

type Props = PullProps & {
  target: PullRef;
  revision: number;
  loaded: (item: PullDetail) => void;
  back: () => void;
};
export function PullInspector(props: Props) {
  const ws = useWorkspace();
  const { target, revision, loaded, back } = props;
  const [item, show] = useState<PullDetail>();
  const [error, fail] = useState("");
  const [loading, busy] = useState(true);
  const [retry, refresh] = useState(0);
  const [tab, go] = useState("Summary");
  const [copy, setCopy] = useState("");
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => close.current?.focus(), []);
  useEffect(() => {
    if (!item) return;
    for (const t of props.state.threads) {
      const current = t.pullRequests?.find((link) => samePull(link, item));
      if (
        current &&
        (current.title !== item.title || current.state !== item.state || current.draft !== item.draft)
      )
        props.patch(
          (thread) => ({
            pullRequests: thread.pullRequests?.map((link) =>
              samePull(link, item) ? linkOf(item) : link,
            ),
          }),
          t.id,
        );
    }
  }, [item, props.state.threads, props.patch]);
  useEffect(() => {
    let current = true;
    busy(true);
    fail("");
    ws.call("pull", { repository: target.repository, number: target.number })
      .then((data) => {
        if (!current) return;
        show(data);
        loaded(data);
      })
      .catch((e) => {
        if (current) fail(e.message);
      })
      .finally(() => {
        if (current) busy(false);
      });
    return () => {
      current = false;
    };
  }, [target.repository, target.number, revision, retry]);
  useEffect(() => {
    if (!copy) return;
    const timer = setTimeout(() => setCopy(""), 2500);
    return () => clearTimeout(timer);
  }, [copy]);
  const reload = () => refresh((n) => n + 1);
  const act: Act = async (action) => {
    await ws.call("pullAction", { repository: target.repository, number: target.number }, action);
    reload();
  };
  return (
    <section className="pr-detail fill" aria-label="Pull request detail" aria-busy={loading}>
      <div className="pr-bar">
        <button data-tip aria-label="Back to List" ref={close} onClick={back}>
          <ArrowLeft />
        </button>
        <span className="clip">{target.repository}</span>
        {item && (
          <a href={item.url} data-tip={"Open on " + item.service} target="_blank" rel="noreferrer">
            <Glyph item={item} />#{item.number}
            <ExternalLink />
          </a>
        )}
        <span className="fill" />
        <button data-tip aria-label="Refresh pull request" disabled={loading} onClick={reload}>
          <RefreshCw className={loading ? "spin" : ""} />
        </button>
        {item && (
          <>
            <button
              data-tip
              aria-label="Copy Link"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(item.url);
                  setCopy("Copied");
                } catch {
                  setCopy("Copy failed");
                }
              }}
            >
              {copy || <Link />}
            </button>
            <ThreadActions item={item} props={props} />
          </>
        )}
        <button
          className="pr-narrow"
          data-tip
          aria-label="Close pull requests"
          onClick={() => props.choose(undefined)}
        >
          <X />
        </button>
      </div>
      <article className="scroll fill">
        {error && (
          <Failure
            message={(item ? "Showing previously loaded details. " : "") + error}
            retry={reload}
          />
        )}
        {loading && !item && <div className="pr-status">Loading pull request…</div>}
        {item && (
          <>
            <h2 dir="auto">{item.title}</h2>
            <div className="pr-line">
              <Person name={item.author} /> · updated <Time date={item.updatedAt} /> ·{" "}
              {item.draft ? "Draft" : item.state}
            </div>
            <div className="pr-line pr-branch">
              <code className="clip" data-tip={item.base}>
                {item.base}
              </code>
              <ArrowLeft />
              <code className="clip" data-tip={item.head}>
                {item.head}
              </code>
              <span className="fill" />
              <FileDiff aria-label="Files Changed" />
              {item.changedFiles}
              <Changes item={item} />
            </div>
            <PullActions item={item} act={act} />
            <div className="pr-tabs">
              <div role="group" aria-label="Pull request tabs">
                {["Summary", "Timeline", "Code"].map((name) => (
                  <button
                    key={name}
                    aria-pressed={name === tab}
                    disabled={name === "Code" && !item.changedFiles}
                    onClick={() => go(name)}
                  >
                    {name}
                  </button>
                ))}
              </div>
              {item.conflicts && <Signal value="CONFLICTING" />}
              {item.checks && <Signal value={item.checks} />}
            </div>
            {tab === "Summary" ? (
              <Summary item={item} />
            ) : tab === "Timeline" ? (
              <Timeline item={item} />
            ) : (
              <Files key={item.sha} item={item} />
            )}
          </>
        )}
      </article>
    </section>
  );
}
