import { useEffect, useRef, useState } from "react";
import { ArrowLeft, MessageSquare, PanelRight, RefreshCw, X } from "lucide-react";
import {
  defaultFilters,
  issueKey,
  issueName,
  issueRef,
  issueScope,
  sameIssue,
  type IssuePreferences,
  type IssueRef,
} from "../../../packages/issues/types";
import { ariaKey, commandOf } from "../../../packages/preferences/keys";
import type { Project, State } from "../../../packages/protocol";
import { useWorkspace, WorkspaceContext, workspaceIn } from "../app/workspace";
import { usePreferences } from "../settings/context";
import { age } from "../app/state";
import { dateTime } from "../app/time";
import { Actor, Failure, Glyph, Label, useRead } from "./common";
import { IssueControls } from "./IssueFilters";
import { IssueDetailPanel } from "./IssueDetailPanel";
import { IssueSources } from "./IssueSources";
import { NewIssue } from "./NewIssue";
import { merge, placeOf, readMore, readPlaces } from "./places";
import "./issues.css";

type Props = {
  projects: Project[];
  state: State;
  change: (patch: Partial<State>) => void;
  select: (id: string) => void;
  issue?: IssueRef;
  selectIssue: (issue: IssueRef | undefined) => void;
  close: () => void;
};
export function IssuesPage({ projects, state, change, select, issue, selectIssue, close }: Props) {
  const ws = useWorkspace();
  const { timeFormat } = usePreferences();
  const prefs = state.issuePreferences ?? { filters: defaultFilters, views: [] };
  const save = (patch: Partial<IssuePreferences>) =>
    change({ issuePreferences: { ...prefs, ...patch } });
  const [query, debounce] = useState(prefs.filters.q);
  const [folded, fold] = useState<IssueRef>();
  const toggle = () => fold((old) => (old === issue ? undefined : issue));
  const [width, resize] = useState(prefs.width ?? Math.floor(innerWidth / 2));
  const [tabs, setTabs] = useState<IssueRef[]>([]);
  if (issue && !tabs.some((tab) => sameIssue(tab, issue))) setTabs([...tabs, issue]);
  const frame = useRef<HTMLDivElement>(null);
  const filters = { ...prefs.filters, q: query };
  const source = prefs.sources?.[ws.project];
  const scope = source && issueScope(source);
  const everywhere = !!prefs.everywhere && projects.length > 1;
  const places = everywhere
    ? projects.map((project) => placeOf(workspaceIn(project), prefs.sources?.[project.id]))
    : [placeOf(ws, source)];
  const list = useRead(
    JSON.stringify([filters, everywhere ? places.map((p) => [p.ws.project, p.scope]) : scope]),
    () => readPlaces(places, filters),
  );
  const { data: listing, busy, error } = list;
  const data = listing && merge(listing, filters.order);
  const only = everywhere ? undefined : listing?.parts[0]?.page;
  const home =
    issue?.project !== ws.project && projects.find((project) => project.id === issue?.project);
  const open = !!issue && folded !== issue;
  function loadMore() {
    if (listing) void list.run(() => readMore(listing, filters), "more");
  }
  function choose(ref: IssueRef) {
    selectIssue(ref);
    fold(undefined);
  }
  function refresh() {
    void list.run(() => readPlaces(places, filters, listing));
  }
  useEffect(() => {
    const timer = setTimeout(() => debounce(prefs.filters.q), 250);
    return () => clearTimeout(timer);
  }, [prefs.filters.q]);
  useEffect(() => {
    function keys(e: KeyboardEvent) {
      if (!issue || e.defaultPrevented || document.querySelector(":popover-open,dialog[open],.overlay"))
        return;
      if (commandOf(e) === "panel") {
        e.preventDefault();
        toggle();
      }
    }
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, [issue]);
  return (
    <div ref={frame} className={"issues-page fill" + (open ? " is-split" : "")}>
      <div className="is-list pane fill">
        <div className="is-header row">
          <button aria-label="Back to workspace" data-tip onClick={close}>
            <ArrowLeft />
          </button>
          <strong className="fill">Issues</strong>
          <button
            aria-label="Toggle right panel"
            data-tip={issue ? "Toggle right panel" : "Select an issue first"}
            aria-keyshortcuts={ariaKey("panel")}
            disabled={!issue}
            aria-pressed={open}
            onClick={toggle}
          >
            <PanelRight />
          </button>
        </div>
        <div className="scroll fill">
          <div className="is-content">
            <div className="is-tools row">
              <IssueControls
                prefs={prefs}
                save={save}
                scope={everywhere ? undefined : (only ?? scope ?? issue)}
              />
              {only?.creates && (
                <NewIssue
                  key={issueKey({ ...only, number: 0 })}
                  scope={only}
                  service={only.service}
                  created={(created) => {
                    choose(issueRef(created));
                    refresh();
                  }}
                />
              )}
              <button
                className="is-tool"
                aria-label="Refresh issues"
                data-tip
                disabled={busy === "read"}
                onClick={refresh}
              >
                <RefreshCw className={busy === "read" ? "spin" : ""} />
              </button>
            </div>
            <IssueSources
              page={only}
              source={source}
              everywhere={projects.length > 1 ? everywhere : undefined}
              choose={(next, all = false) =>
                save({
                  filters: { ...prefs.filters, labels: [], assignee: "" },
                  sources: { ...prefs.sources, [ws.project]: next },
                  everywhere: all,
                })
              }
            />
            {error && list.failed !== "more" && <Failure message={error} retry={refresh} />}
            {!data && !error && <p role="status">Loading issues…</p>}
            {data && (
              <>
                {!data.rows.length && (
                  <p>{query ? "Nothing matches that." : "No issues under these filters."}</p>
                )}
                {data.rows.map((row) => (
                  <div key={issueKey(row)} className="is-line">
                    <button
                      className="is-row"
                      aria-current={(open && sameIssue(issue, row)) || undefined}
                      onClick={() => choose(issueRef(row))}
                    >
                      <Glyph row={row} />
                      <span className="fill">
                        <span className="is-first row">
                          <span dir="auto" className="is-subject clip" data-tip={row.title}>
                            {row.title}
                          </span>
                          <code>
                            {everywhere && !row.key && row.repository}
                            {issueName(row)}
                          </code>
                          <span className="is-count row">
                            {row.assignees.slice(0, 3).map((a) => (
                              <Actor key={a} login={a} compact />
                            ))}
                            {row.commentCount > 0 && (
                              <>
                                <MessageSquare />
                                {row.commentCount}
                              </>
                            )}
                          </span>
                        </span>
                        <span className="is-meta row">
                          <Actor login={row.author} />
                          <span className="is-tags row">
                            {row.labels.slice(0, 3).map((l) => (
                              <Label key={l.name} label={l} />
                            ))}
                            {row.labels.length > 3 && "+" + (row.labels.length - 3)}
                          </span>
                          <time data-tip={dateTime(row.updatedAt, timeFormat)}>
                            {age(Date.parse(row.updatedAt))}
                          </time>
                        </span>
                      </span>
                    </button>
                  </div>
                ))}
                {error && list.failed === "more" ? (
                  <Failure message={error} retry={loadMore} />
                ) : (
                  data.more && (
                    <button disabled={!!busy} onClick={loadMore}>
                      {busy === "more" ? "Loading…" : "Load more"}
                    </button>
                  )
                )}
                {!!listing?.failed.length && (
                  <details className="is-failed">
                    <summary>
                      {listing.failed.length === 1
                        ? "1 project is not in this list"
                        : listing.failed.length + " projects are not in this list"}
                    </summary>
                    {listing.failed.map(({ name, reason }) => (
                      <p key={name}>
                        <strong>{name}</strong> {reason}
                      </p>
                    ))}
                  </details>
                )}
              </>
            )}
          </div>
        </div>
      </div>
      {issue && (
        <div className="is-detail-wrap" hidden={!open} style={{ width }}>
          <div
            className="divider"
            onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
            onPointerMove={(e) => {
              if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                const rect = frame.current!.getBoundingClientRect();
                resize(Math.max(345, Math.min(rect.width - 345, rect.right - e.clientX)));
              }
            }}
            onPointerUp={() => save({ width })}
          />
          <div className="is-detail pane fill">
            <div className="is-header row">
              <button data-tip aria-label="Back to issues" onClick={toggle}>
                <ArrowLeft />
              </button>
              <div className="is-tabs row fill">
                {tabs.map((ref) => (
                  <div
                    key={issueKey(ref)}
                    className={"row" + (sameIssue(ref, issue) ? " selected" : "")}
                  >
                    <button onClick={() => choose(ref)}>{issueName(ref)}</button>
                    <button
                      aria-label={"Close " + issueName(ref)}
                      onClick={() => {
                        const remaining = tabs.filter((t) => t !== ref);
                        setTabs(remaining);
                        if (sameIssue(ref, issue)) selectIssue(remaining.at(-1));
                      }}
                    >
                      <X />
                    </button>
                  </div>
                ))}
              </div>
            </div>
            <WorkspaceContext.Provider value={home ? workspaceIn(home) : ws}>
              <IssueDetailPanel key={issueKey(issue)} {...{ issue, state, select, change, refresh }} />
            </WorkspaceContext.Provider>
          </div>
        </div>
      )}
    </div>
  );
}
