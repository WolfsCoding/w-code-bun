import { useEffect, useRef, useSyncExternalStore } from "react";
import { ArrowRight, Check, ChevronDown, ChevronLeft, ChevronRight, FileText } from "lucide-react";
import type { GuideStop, ReviewGuide } from "../../../packages/pulls/guide";
import { linkOf, pullRef, type PullDetail } from "../../../packages/pulls/model";
import type { Act } from "./Actions";
import { Menu, Time } from "./Controls";
import { Excerpt } from "./Remarks";
import { Content, reason, Refused } from "./Review";
import type { PullProps } from "./index";
import { useWorkspace } from "../app/workspace";

const judge: Record<NonNullable<GuideStop["attention"]>["kind"], string> = {
  tradeoff: "A tradeoff to weigh",
  contract: "A contract to check",
  product: "A product call",
  risk: "A risk to judge",
  accessibility: "An accessibility call",
};

// Writing takes a while, so it goes on when another tab or pull request is opened.
type Tour = { guide?: ReviewGuide; writing?: symbol; error?: string; position: number };
const start: Tour = { position: 0 };
const tours = new Map<string, Tour>();
const listeners = new Set<() => void>();
function change(url: string, patch: Partial<Tour>) {
  tours.set(url, { ...(tours.get(url) ?? start), ...patch });
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

type Props = { item: PullDetail; act: Act; open: (path: string) => void } & Pick<
  PullProps,
  "thread" | "draft"
>;
export function Guide({ item, act, open, thread, draft }: Props) {
  const ws = useWorkspace();
  const { url, repository, number } = item;
  const tour = useSyncExternalStore(subscribe, () => tours.get(url) ?? start);
  const { guide, writing, error } = tour;
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (tours.get(url)?.guide) return;
    ws.call("pullGuide", url)
      .then((saved) => {
        if (saved && !tours.get(url)?.guide) change(url, { guide: saved });
      })
      .catch((e) => change(url, { error: reason(e) }));
  }, [ws, url]);
  async function write() {
    const call = Symbol();
    const mine = () => tours.get(url)?.writing === call;
    change(url, { writing: call, error: undefined });
    try {
      const { id, provider, account } = thread;
      const pull = { ...pullRef(item), url };
      const written = await ws.call("writePullGuide", id, provider, pull, account);
      if (mine()) change(url, { guide: written, writing: undefined, position: 0 });
    } catch (e) {
      if (mine()) change(url, { writing: undefined, error: reason(e) });
    }
  }
  function stopWriting() {
    change(url, { writing: undefined });
    void ws.call("cancelPullGuide", url).catch(() => {});
  }
  const button = writing ? (
    <button className="pr-more" onClick={stopWriting}>
      Stop
    </button>
  ) : (
    <button className="pr-more" onClick={write}>
      {guide ? "Rewrite guide" : "Write guide"}
    </button>
  );
  const status = (
    <>
      <Refused>{error ?? ""}</Refused>
      {writing && <p role="status">Reading the changes and writing the guide…</p>}
    </>
  );
  if (!guide)
    return (
      <div className="pr-guide">
        {!writing && (
          <p>
            A guide leads you through the changes in order: what each step does, the code that matters
            and what needs your judgment. Writing one sends the description and the diff to the provider
            that writes your titles and commit messages.
          </p>
        )}
        {status}
        {button}
      </div>
    );

  const { stops } = guide;
  const position = Math.min(tour.position, stops.length - 1);
  const stop = stops[position];
  const next = stops[position + 1];
  const outdated = guide.sha !== item.sha;
  // Its lines are those of an earlier commit, so nothing on the current ones belongs beside them.
  const shown = outdated ? { ...item, sha: guide.sha, threads: [], can: [] } : item;
  function go(to: number) {
    change(url, { position: to });
    top.current?.scrollIntoView({ block: "start" });
  }
  return (
    <div className="pr-guide" ref={top}>
      {(outdated || guide.partial || !!guide.hidden.length) && (
        <div className="pr-pending">
          {outdated && (
            <p>New commits arrived since this guide was written. It shows the earlier code.</p>
          )}
          {guide.partial && <p>This pull request is large. The guide covers only its first files.</p>}
          {!!guide.hidden.length && (
            <p>Not sent, because the name suggests secrets: {guide.hidden.join(", ")}</p>
          )}
        </div>
      )}
      {status}
      <div className="pr-line">
        <Menu
          title="Stops"
          button={
            <>
              Stop {position + 1} of {stops.length}
              <ChevronDown />
            </>
          }
        >
          {stops.map((other, i) => (
            <button className="item" key={i} aria-current={i === position} onClick={() => go(i)}>
              {i + 1}. {other.title}
              {i === position && (
                <small>
                  <Check />
                </small>
              )}
            </button>
          ))}
        </Menu>
        <button
          data-tip
          aria-label="Previous stop"
          disabled={!position}
          onClick={() => go(position - 1)}
        >
          <ChevronLeft />
        </button>
        <button data-tip aria-label="Next stop" disabled={!next} onClick={() => go(position + 1)}>
          <ChevronRight />
        </button>
        <span className="fill" />
        <small>
          Written <Time date={guide.date} />
        </small>
        {button}
      </div>
      <h2>{stop.title}</h2>
      {stop.summary && <Content text={stop.summary} />}
      {stop.attention && (
        <div className="pr-judge" role="note">
          <strong>{judge[stop.attention.kind]}</strong>
          <Content text={stop.attention.note} />
        </div>
      )}
      {stop.excerpts.map((excerpt) => (
        <figure key={position + excerpt.path + excerpt.patch}>
          <figcaption>
            <button className="pr-text-button clip" onClick={() => open(excerpt.path)}>
              {excerpt.path}
            </button>
            {excerpt.caption}
          </figcaption>
          <Excerpt path={excerpt.path} patch={excerpt.patch} item={shown} act={act} />
          {excerpt.notes.map((note) => (
            <div className="pr-note" key={note.line + note.title}>
              <strong>
                Line {note.line}: {note.title}
              </strong>
              {note.body && <Content text={note.body} />}
            </div>
          ))}
        </figure>
      ))}
      {!!stop.files.length && (
        <section>
          <h3>{stop.excerpts.length ? "Also in this step" : "Files in this step"}</h3>
          {stop.files.map(({ path, note }) => (
            <div className="pr-guide-file" key={path}>
              <button className="pr-text-button" onClick={() => open(path)}>
                <FileText />
                {path}
              </button>
              {note && <small>{note}</small>}
            </div>
          ))}
        </section>
      )}
      {!!stop.questions.length && (
        <section>
          <h3>Ask in a new thread</h3>
          {stop.questions.map((question) => (
            <button
              className="pr-text-button"
              key={question}
              onClick={() =>
                draft(
                  linkOf(item),
                  `${question}\n\nThis is about “${stop.title}” in ${item.url} (head ${guide.sha})\nKeep this read-only. Do not post or change anything remotely.`,
                )
              }
            >
              {question}
            </button>
          ))}
        </section>
      )}
      {next && (
        <button className="pr-next" onClick={() => go(position + 1)}>
          Next: {next.title}
          <ArrowRight />
        </button>
      )}
    </div>
  );
}
