import { usePreferences } from "../settings/context";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  ArrowLeft,
  Check,
  ChevronRight,
  ExternalLink,
  Eye,
  FileDiff,
  GitBranch,
  GitFork,
  GitMergeConflict,
  Hammer,
  Link,
  LoaderCircle,
  MessagesSquare,
  RefreshCw,
  Tag,
  Users,
  X,
} from "@w-code/icons";
import { linkOf, pullRef, samePull, type PullDetail, type PullRef } from "@w-code/pulls/model";
import type { PullProps } from ".";
import { PullActions, type Act } from "./Actions";
import { Files } from "./Code";
import { Changes, Failure, Glyph, Labels, Menu, Person, Signal, Time } from "./Controls";
import { Heading, Picker } from "./Edit";
import { Guide } from "./Guide";
import { fixAllTask, conflictTask, findingsOf, isFailed } from "./findings";
import { FixButton, HandoffProvider, useHandoff } from "./Handoff";
import { ReactionBar, ReactionsProvider } from "./Reactions";
import { Content, Timeline } from "./Review";
import { StackMenu } from "./Stack";
import { startWatch } from "@w-code/pulls/watch";
import { withoutWatch } from "./usePullWatches";
import { useWorkspace } from "../app/workspace";
import { PageContext } from "../ui/RemoteMarkdown";
import { SearchField } from "../ui/TextField";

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
function Summary({ item, act }: { item: PullDetail; act: Act }) {
  // Someone who answers a review on their own pull request does not review it.
  const reviews = item.events.filter((event) => event.state && event.author !== item.author);
  const reviewers = [...new Set([...item.requested, ...reviews.map((event) => event.author)])];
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
          <Picker kind="reviewers" item={item} act={act} />
        </span>
      </div>
      <div className="pr-property">
        <span>
          <Tag />
          Labels
        </span>
        <span>
          {item.labels.length ? <Labels labels={item.labels} /> : "None"}
          <Picker kind="labels" item={item} act={act} />
        </span>
      </div>
      {(!!item.assignees.length || item.can.includes("assignees")) && (
        <div className="pr-property">
          <span>
            <Users />
            Assignees
          </span>
          <span>
            {item.assignees.length
              ? item.assignees.map((name) => <Person key={name} name={name} />)
              : "None"}
            <Picker kind="assignees" item={item} act={act} />
          </span>
        </div>
      )}
      <Section title="Description">
        {item.body ? (
          <Content
            text={item.body}
            save={
              item.can.includes("edit")
                ? (body) => {
                    const { title } = item;
                    return act({ kind: "edit", title, body, from: { title, body: item.body } });
                  }
                : undefined
            }
          />
        ) : (
          <small>No description provided.</small>
        )}
        <ReactionBar subject={item.id} />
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
            <span className="fill" />
            {isFailed(run) && <FixButton finding={{ kind: "run", run }} />}
            <Signal value={run.state} run />
          </div>
        ))}
        {item.partialChecks && (
          <small>Showing the first 100 checks. Open {item.service} to see all checks.</small>
        )}
      </Section>
    </div>
  );
}

function ThreadActions({ item, props }: { item: PullDetail; props: PullProps }) {
  const { thread, state, patch, select, draft } = props;
  const handoff = useHandoff();
  const findings = findingsOf(item).length;
  const [search, filter] = useState("");
  const linked = state.threads.filter((t) => t.pullRequests?.some((link) => samePull(link, item)));
  const choices = [thread, ...state.threads.filter((t) => t !== thread && !t.side)].filter((t) =>
    t.title.toLowerCase().includes(search.toLowerCase()),
  );
  function toggle(id: string) {
    patch((t) => {
      const links = t.pullRequests ?? [];
      return links.some((link) => samePull(link, item))
        ? { ...withoutWatch(t, item), pullRequests: links.filter((link) => !samePull(link, item)) }
        : { pullRequests: [...links, linkOf(item)] };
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
      <SearchField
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
      {handoff && item.state === "open" && (findings > 0 || item.conflicts) && (
        <>
          <div className="pr-caption">{handoff.here ? "Fix in this thread" : "Fix in new thread"}</div>
          {findings > 0 && (
            <button className="item" onClick={() => handoff.start(fixAllTask(item))}>
              <Hammer />
              {findings === 1 ? "Fix the open finding" : `Fix all ${findings} findings`}
            </button>
          )}
          {item.conflicts && (
            <button className="item" onClick={() => handoff.start(conflictTask(item))}>
              <GitMergeConflict />
              Resolve conflicts
            </button>
          )}
        </>
      )}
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

function Watch({ item, thread, patch }: { item: PullDetail } & Pick<PullProps, "thread" | "patch">) {
  const watched = thread.watching?.some((watch) => samePull(watch, item));
  if (!watched && item.state !== "open") return null;
  return (
    <button
      aria-label={watched ? "Stop watching" : "Watch"}
      aria-pressed={!!watched}
      data-tip={
        watched
          ? `“${thread.title}” continues when checks finish, someone comments or it is merged. Click to stop.`
          : `Continue “${thread.title}” when checks finish, someone comments or it is merged`
      }
      onClick={() =>
        patch((t) => {
          const { watching } = withoutWatch(t, item);
          if (watched) return { watching };
          const links = t.pullRequests ?? [];
          return {
            watching: [...(watching ?? []), startWatch(item)],
            pullRequests: links.some((link) => samePull(link, item)) ? links : [...links, linkOf(item)],
          };
        })
      }
    >
      <Eye />
      <span>{watched ? "Watching" : "Watch"}</span>
    </button>
  );
}

// The menu of T3 Code's PullRequestCheckoutMenu.
function Checkout({
  item,
  checkout,
  worktrees,
}: { item: PullDetail } & Pick<PullProps, "checkout" | "worktrees">) {
  const [busy, setBusy] = useState(false);
  async function run(place: "worktree" | "checkout") {
    setBusy(true);
    await checkout(pullRef(item), place);
    setBusy(false);
  }
  const places = [
    [
      "worktree",
      GitFork,
      "In a separate worktree",
      "Its own folder and thread. Nothing you have open moves.",
    ],
    ["checkout", GitBranch, "In this repository", "Switches the branch you are working in."],
  ] as const;
  return (
    <Menu
      title="Check out"
      disabled={busy}
      button={
        <>
          {busy ? <LoaderCircle className="spin" /> : <GitBranch />}
          <span className="pr-checkout">{busy ? "Checking out…" : "Check out"}</span>
        </>
      }
    >
      {places.map(([place, Icon, label, hint]) => (
        <button
          key={place}
          className="item pr-place"
          disabled={place === "worktree" && !worktrees}
          onClick={() => void run(place)}
        >
          <Icon />
          <span>
            {label}
            <small>{hint}</small>
          </span>
        </button>
      ))}
    </Menu>
  );
}

type Props = PullProps & {
  target: PullRef;
  /** It belongs to another project than the selected thread, which then cannot watch it. */
  elsewhere: boolean;
  revision: number;
  loaded: (item: PullDetail) => void;
  back: () => void;
  proactive?: boolean;
};
export function PullInspector(props: Props) {
  const ws = useWorkspace();
  const { target, revision, loaded, back } = props;
  const [item, show] = useState<PullDetail>();
  const [error, fail] = useState("");
  const [loading, busy] = useState(true);
  const [retry, refresh] = useState(0);
  const { reviewGuidesEnabled } = usePreferences();
  const [tab, go] = useState("Summary");
  if (tab === "Guide" && !reviewGuidesEnabled) go("Summary");
  /** The file the guide sent the reader to. */
  const [file, aim] = useState<string>();
  const [copy, setCopy] = useState("");
  const close = useRef<HTMLButtonElement>(null);
  // Set once the user merged or closed it here. A watching thread need not tell them.
  const ended = useRef(false);
  useEffect(() => {
    if (!props.proactive) close.current?.focus();
  }, []);
  useEffect(() => {
    if (!item) return;
    for (const t of props.state.threads) {
      if (ended.current && item.state !== "open" && t.watching?.some((watch) => samePull(watch, item)))
        props.patch((thread) => withoutWatch(thread, item), t.id);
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
    ws.call("pull", pullRef(target))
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
  const latest = useRef(props.choose);
  useEffect(() => {
    latest.current = props.choose;
  });
  const act = useCallback<Act>(
    async (action) => {
      const opened = await ws.call("pullAction", pullRef(target), action);
      if (opened) return latest.current(opened);
      if (["merge", "mergeStack", "close"].includes(action.kind)) ended.current = true;
      refresh((n) => n + 1);
    },
    [ws, target.repository, target.number],
  );
  const standalone = props.proactive && props.thread.pullRequests?.length === 1;
  const page = (
    <section className="pr-detail fill" aria-label="Pull request detail" aria-busy={loading}>
      <div className="pr-bar">
        <button
          data-tip
          aria-label={standalone ? "Close pull request" : "Back to List"}
          ref={close}
          onClick={back}
        >
          {standalone ? <X /> : <ArrowLeft />}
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
            {!props.elsewhere && <Watch item={item} thread={props.thread} patch={props.patch} />}
            {!props.elsewhere && <Checkout item={item} {...props} />}
            <ThreadActions item={item} props={props} />
          </>
        )}
      </div>
      <article className="scroll fill">
        {error && (
          <Failure
            message={(item ? "Showing previously loaded details. " : "") + error}
            retry={reload}
          />
        )}
        {error && !item && !target.host && (
          <a
            className="pr-elsewhere"
            href={`https://github.com/${target.repository}/pull/${target.number}`}
            target="_blank"
            rel="noreferrer"
          >
            Open on GitHub
          </a>
        )}
        {loading && !item && <div className="pr-status">Loading pull request…</div>}
        {item && (
          <>
            <Heading item={item} act={act} />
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
            <StackMenu item={item} act={act} choose={props.choose} />
            <PullActions item={item} act={act} />
            <div className="pr-tabs">
              <div role="group" aria-label="Pull request tabs">
                {["Summary", "Timeline", "Code", ...(reviewGuidesEnabled ? ["Guide"] : [])].map(
                  (name) => (
                    <button
                      key={name}
                      aria-pressed={name === tab}
                      disabled={["Code", "Guide"].includes(name) && !item.changedFiles}
                      onClick={() => {
                        aim(undefined);
                        go(name);
                      }}
                    >
                      {name}
                    </button>
                  ),
                )}
              </div>
              {item.conflicts && <Signal value="CONFLICTING" />}
              {item.checks && <Signal value={item.checks} />}
            </div>
            {tab === "Summary" ? (
              <Summary item={item} act={act} />
            ) : tab === "Timeline" ? (
              <Timeline item={item} act={act} save={props.save} />
            ) : tab === "Guide" && reviewGuidesEnabled ? (
              <Guide
                item={item}
                act={act}
                thread={props.thread}
                draft={props.draft}
                open={(path) => {
                  aim(path);
                  go("Code");
                }}
              />
            ) : (
              <Files key={item.sha} item={item} act={act} target={file} save={props.save} />
            )}
          </>
        )}
      </article>
    </section>
  );
  return (
    <HandoffProvider item={item} props={props}>
      <ReactionsProvider item={item}>
        <PageContext value={item?.service === "GitHub" ? item.url : ""}>{page}</PageContext>
      </ReactionsProvider>
    </HandoffProvider>
  );
}
