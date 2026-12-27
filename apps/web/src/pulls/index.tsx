import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowDownUp,
  Bookmark,
  CalendarArrowDown,
  CalendarArrowUp,
  Check,
  Clock,
  Layers,
  LoaderCircle,
  MessageSquare,
  Plug2,
  RefreshCw,
  Trash2,
  X,
} from "@w-code/icons";
import { commandOf } from "@w-code/preferences/keys";
import {
  defaults,
  pullReference,
  rowStatus,
  samePull,
  type PullDetail,
  type PullFilters,
  type PullLink,
  type PullRef,
  type PullRow,
} from "@w-code/pulls/model";
import type { PreferencePatch } from "@w-code/preferences";
import type { Project, State, Thread } from "@w-code/contracts";
import { useWorkspace, WorkspaceContext, workspaceIn } from "../app/workspace";
import { Changes, Failure, Glyph, Labels, Menu, Person, Signal, Time } from "./Controls";
import { countFilters, PullFilterMenu } from "./Filters";
import { SearchField, TextField } from "../ui/TextField";
import type { Task } from "./findings";
import { PullInspector } from "./Inspector";
import { merge, partOf, readLast, readMore, readPlaces, type Listing } from "./places";
import "./pulls.css";

/** A thread there has none of the files and folders of the selected one. */
const newIn = (project: Project): Partial<Thread> => ({
  project: project.id,
  worktree: undefined,
  tabs: [],
  active: "",
});

export type PullProps = {
  projects: Project[];
  target: PullRef | null;
  choose: (target: PullRef | null | undefined) => void;
  thread: Thread;
  state: State;
  select: (id: string) => void;
  sidebar: (open: boolean) => void;
  patch: (change: (thread: Thread) => Partial<Thread>, id?: string) => void;
  change: (patch: Partial<State>) => void;
  draft: (link: PullLink, prompt: string, change?: Partial<Thread>) => void;
  /** Saves how diffs are shown. */
  save: (patch: PreferencePatch) => void;
  /** Checks it out and opens a thread there. It reports a failure itself. */
  checkout: (ref: PullRef, place: "worktree" | "checkout") => Promise<void>;
  /** Whether worktrees can be made here. */
  worktrees?: boolean;
  /** Adds to the message being written in the selected thread, and goes there with `show`. */
  addTask: (task: Task, show?: boolean) => void;
};
const sorts = [
  ["updated", "Recently updated", Clock],
  ["newest", "Newest", CalendarArrowDown],
  ["oldest", "Oldest", CalendarArrowUp],
  ["comments", "Most comments", MessageSquare],
] as const;

/** Beside a conversation, show only its linked requests. A single link goes
 * straight to the same review tools as the Pull Requests page. */
export function LinkedPullRequests(props: PullProps) {
  const links = props.thread.pullRequests ?? [];
  const [chosen, select] = useState<PullLink>();
  const target = links.length === 1 ? links[0] : links.find((link) => chosen && samePull(link, chosen));
  const close = () => props.choose(undefined);
  return (
    <section className="pulls pane fill" aria-label="Linked pull requests">
      {target ? (
        <PullInspector
          key={target.url}
          {...props}
          target={target}
          elsewhere={false}
          revision={0}
          loaded={() => {}}
          proactive
          back={links.length === 1 ? close : () => select(undefined)}
        />
      ) : (
        <div className="pr-list">
          <div className="pr-bar">
            <h1 className="fill">Pull requests</h1>
            <button data-tip aria-label="Close pull requests" onClick={close}>
              <X />
            </button>
          </div>
          <div className="scroll fill">
            {links.map((link) => (
              <button className="pr-row" key={link.url} onClick={() => select(link)}>
                <Glyph item={link} />
                <span className="clip fill">{link.title}</span>
                <code>
                  {link.repository}#{link.number}
                </code>
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

export function PullRequests(props: PullProps) {
  const ws = useWorkspace();
  const { projects, target, choose, thread, state, change, sidebar } = props;
  useEffect(() => {
    const narrow = matchMedia("(max-width: 850px)");
    function collapse() {
      if (narrow.matches) sidebar(false);
    }
    collapse();
    narrow.addEventListener("change", collapse);
    return () => narrow.removeEventListener("change", collapse);
  }, [sidebar]);
  const [filters, setFilters] = useState(defaults);
  const everywhere = !!state.pullsEverywhere && projects.length > 1;
  const [listing, setListing] = useState<Listing>();
  const [loading, busy] = useState(true);
  const [failure, fail] = useState("");
  /** With `more` it continues that list. */
  const [request, load] = useState<{ more?: Listing }>({});
  const [revision, refresh] = useState(0);
  const search = useRef<HTMLInputElement>(null);
  /** Where a number alone belongs, also while the list is read again. */
  const shown = useRef<Omit<PullRef, "number"> | undefined>(target ?? undefined);

  const list = useRef<HTMLDivElement>(null);
  const selected = useRef<HTMLButtonElement>(null);
  const [width, resize] = useState(50);
  const rows = listing && merge(listing, filters.sort);
  const only = everywhere ? undefined : listing?.parts[0]?.page;
  const total = listing?.parts.reduce<number | null>(
    (sum, { page }) => (sum === null || page.total === null ? null : sum + page.total),
    0,
  );
  const next = listing?.parts.some(({ page }) => page.next);
  // A link names no project, so the lists tell which one has it.
  const home = target && (target.project ?? partOf(listing, target)?.place.project ?? thread.project);
  const elsewhere =
    home !== thread.project ? projects.find((project) => project.id === home) : undefined;
  const views = state.pullViews ?? [];
  function restart() {
    setListing(undefined);
    load({});
    choose(null);
  }
  function filter(next: PullFilters) {
    setFilters(next);
    restart();
  }
  const update = (patch: Partial<PullFilters>) => filter({ ...filters, ...patch });
  function setEverywhere(pullsEverywhere: boolean) {
    change({ pullsEverywhere });
    restart();
  }
  function back() {
    choose(null);
    requestAnimationFrame(() => (selected.current ?? search.current)?.focus());
  }
  // The detail is read after each change, so its row does not wait for the next list. A stack also
  // merges the rows of its other layers.
  const loaded = useCallback((item: PullDetail) => {
    function current(row: PullRow): PullRow {
      if (samePull(row, item)) return { ...row, ...item };
      const layer = item.stack?.layers.find(({ number }) => samePull(row, { ...item, number }));
      return layer ? { ...row, state: layer.state, draft: layer.draft } : row;
    }
    setListing(
      (prev) =>
        prev && {
          ...prev,
          parts: prev.parts.map(({ place, page }) => ({
            place,
            page: { ...page, rows: page.rows.map(current) },
          })),
        },
    );
  }, []);
  useEffect(() => {
    let current = true;
    busy(true);
    fail("");
    const timer = setTimeout(
      () => {
        // Of two checkouts of a repository the first one stands for both.
        const others = projects.filter((project) => project.id !== ws.project);
        const places = everywhere ? [ws, ...others.map((project) => workspaceIn(project))] : [ws];
        if (!listing)
          void readLast(places, filters).then((last) => current && setListing((now) => now ?? last));
        (request.more ? readMore(request.more, filters) : readPlaces(places, filters))
          .then((next) => {
            if (!current) return;
            if (!request.more && list.current) list.current.scrollTop = 0;
            shown.current = everywhere ? undefined : next.parts[0]?.page;
            setListing(next);
          })
          .catch((e) => {
            if (current) fail(e.message);
          })
          .finally(() => {
            if (current) busy(false);
          });
      },
      filters.search && !request.more ? 280 : 0,
    );
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [filters, request, everywhere]);
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.defaultPrevented || document.querySelector("dialog[open], .overlay, :popover-open")) return;
      if (e.key === "Escape") target ? back() : choose(undefined);
      if (commandOf(e) === "find") {
        e.preventDefault();
        if (!search.current?.offsetWidth) choose(null);
        requestAnimationFrame(() => search.current?.select());
      }
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [target, choose]);
  return (
    <section className="pulls pane fill" aria-label="Pull Requests">
      <section className="pr-list" style={target ? { flexBasis: width + "%" } : undefined}>
        <div className="pr-bar">
          <h1>Pull requests</h1>
        </div>
        <div className="scroll fill" ref={list}>
          <div className="pr-page">
            <div className="pr-tools">
              <SearchField
                className="pr-search"
                ref={search}
                role="searchbox"
                maxLength={256}
                placeholder={target ? "Search pull requests" : "Search pull requests, or label:bug"}
                aria-label="Search pull requests"
                data-tip="Press Enter on a number or pull request URL to open it"
                value={filters.search}
                onChange={(e) => update({ search: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
                  const ref = pullReference(filters.search, shown.current);
                  if (ref) {
                    e.preventDefault();
                    choose(ref);
                  }
                }}
                onPaste={(e) => {
                  const ref = pullReference(e.clipboardData.getData("text"));
                  if (ref) {
                    e.preventDefault();
                    choose(ref);
                  }
                }}
              >
                {loading && <LoaderCircle className="spin" />}
                {filters.search && (
                  <button data-tip aria-label="Clear search" onClick={() => update({ search: "" })}>
                    <X />
                  </button>
                )}
              </SearchField>
              <Menu
                title="Sort pull requests"
                button={
                  <>
                    <ArrowDownUp />
                    Sort
                  </>
                }
              >
                {sorts.map(([sort, label, Icon]) => (
                  <button
                    className="item"
                    key={sort}
                    aria-pressed={filters.sort === sort}
                    onClick={() => update({ sort })}
                  >
                    <Icon />
                    {label}
                    <span className="fill" />
                    {filters.sort === sort && <Check />}
                  </button>
                ))}
              </Menu>
              <PullFilterMenu
                {...{ filters, update, setEverywhere }}
                reset={() => filter(defaults)}
                rows={rows ?? []}
                everywhere={projects.length > 1 ? everywhere : undefined}
              />
              <Menu
                title="Saved views"
                button={
                  <>
                    <Bookmark />
                    Views
                  </>
                }
              >
                {views.map((v) => (
                  <div key={v.name} className="row">
                    <button className="item" onClick={() => filter(v.filters)}>
                      <Bookmark />
                      {v.name}
                    </button>
                    <button
                      data-tip
                      aria-label={"Delete View " + v.name}
                      onClick={() => change({ pullViews: views.filter((x) => x !== v) })}
                    >
                      <Trash2 />
                    </button>
                  </div>
                ))}
                <form
                  className="row"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const name = String(new FormData(e.currentTarget).get("name")).trim();
                    if (!name) return;
                    change({ pullViews: [...views.filter((x) => x.name !== name), { name, filters }] });
                    e.currentTarget.reset();
                    e.currentTarget.closest<HTMLElement>("[popover]")?.hidePopover();
                  }}
                >
                  <TextField
                    name="name"
                    placeholder="View name"
                    aria-label="View name"
                    maxLength={64}
                    required
                  />
                  <button type="submit">Save View</button>
                </form>
              </Menu>
              <Menu title="Connected Hosts" iconOnly button={<Plug2 />}>
                {listing ? (
                  listing.parts.map(({ place, page }) => (
                    <div key={place.project} className="pr-caption">
                      {[page.service, page.host, page.repository].filter(Boolean).join(" · ")}
                    </div>
                  ))
                ) : (
                  <div className="pr-caption">{failure ? "Unavailable" : "Connecting…"}</div>
                )}
              </Menu>
              <button
                className="pr-icon"
                data-tip
                aria-label="Refresh pull requests"
                disabled={loading}
                onClick={() => {
                  load({});
                  refresh((n) => n + 1);
                }}
              >
                <RefreshCw />
              </button>
            </div>
            {rows?.map((item) => {
              const signal = rowStatus(item);
              const current = !!target && samePull(target, item);
              return (
                <button
                  key={item.url}
                  className="pr-row"
                  aria-current={current || undefined}
                  onClick={(e) => {
                    selected.current = e.currentTarget;
                    choose(item);
                  }}
                >
                  <Glyph item={item} />
                  <span className="fill">
                    <span className="pr-heading">
                      <span dir="auto" className="clip" data-tip={item.title}>
                        {item.title}
                      </span>
                      <code>#{item.number}</code>
                      <Changes item={item} />
                    </span>
                    <span className="pr-meta">
                      <Person name={item.author} />
                      <span className="clip">{item.repository}</span>
                      <span className="pr-chips">
                        <Labels labels={item.labels} limit={3} />
                      </span>
                      <span className="pr-tail">
                        {item.layer && (
                          <span
                            className="pr-signal pr-neutral"
                            data-tip={`Layer ${item.layer.position} of ${item.layer.size} in stack`}
                          >
                            <Layers />
                            {item.layer.position}/{item.layer.size}
                          </span>
                        )}
                        {signal && <Signal value={signal} />}
                        <Time date={item.updatedAt} />
                      </span>
                    </span>
                  </span>
                </button>
              );
            })}
            {loading ? (
              <div className="pr-status" role="status">
                Loading…
              </div>
            ) : failure ? (
              <Failure
                message={(listing ? "Showing the last pull requests loaded. " : "") + failure}
                retry={() => load({ ...request })}
              />
            ) : rows && !rows.length ? (
              <div className="pr-status" role="status">
                {only?.total
                  ? "No matches in this repository."
                  : "No pull requests match these filters."}
                {(countFilters(filters) > 0 || filters.search) && (
                  <button onClick={() => filter(defaults)}>Reset Filters</button>
                )}
              </div>
            ) : rows && !next && (total ?? 0) > rows.length ? (
              <div className="pr-status">Narrow your search to see more results.</div>
            ) : null}
            {!loading && !failure && next && (
              <button className="pr-more" onClick={() => load({ more: listing })}>
                Load More
              </button>
            )}
            {!!listing?.failed.length && (
              <details className="pr-failed">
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
          </div>
        </div>
      </section>
      {target && (
        <>
          <div
            className="divider pr-divider"
            onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
            onPointerMove={(e) => {
              if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
              const rect = e.currentTarget.parentElement!.getBoundingClientRect();
              resize(Math.min(65, Math.max(35, (100 * (e.clientX - rect.left)) / rect.width)));
            }}
          />
          <WorkspaceContext value={elsewhere ? workspaceIn(elsewhere) : ws}>
            <PullInspector
              key={target.host + target.repository + "#" + target.number + "@" + elsewhere?.id}
              {...props}
              draft={(link, prompt, change) =>
                props.draft(link, prompt, { ...(elsewhere && newIn(elsewhere)), ...change })
              }
              elsewhere={!!elsewhere}
              target={target}
              revision={revision}
              loaded={loaded}
              back={back}
            />
          </WorkspaceContext>
        </>
      )}
    </section>
  );
}
