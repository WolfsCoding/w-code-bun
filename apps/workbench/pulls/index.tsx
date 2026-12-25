import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowDownUp,
  Bookmark,
  CalendarArrowDown,
  CalendarArrowUp,
  Check,
  Clock,
  ListFilter,
  LoaderCircle,
  MessagesSquare,
  MessageSquare,
  Plug2,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { commandOf } from "../../../packages/preferences/keys";
import {
  defaults,
  pullReference,
  rowStatus,
  samePull,
  type PullDetail,
  type PullFilters,
  type PullLink,
  type PullPage,
  type PullRef,
  type PullRow,
} from "../../../packages/pulls/model";
import type { PreferencePatch } from "../../../packages/preferences";
import type { State, Thread } from "../../../packages/protocol";
import { useWorkspace } from "../app/workspace";
import { Select } from "../ui/Select";
import { Changes, Failure, Glyph, Labels, Menu, Person, Signal, Time } from "./Controls";
import { PullInspector } from "./Inspector";
import { withoutWatch } from "./usePullWatches";
import "./pulls.css";

export type PullProps = {
  target: PullRef | null;
  choose: (target: PullRef | null | undefined) => void;
  thread: Thread;
  state: State;
  select: (id: string) => void;
  sidebar: (open: boolean) => void;
  patch: (change: (thread: Thread) => Partial<Thread>, id?: string) => void;
  change: (patch: Partial<State>) => void;
  draft: (link: PullLink, prompt: string) => void;
  /** Saves how diffs are shown. */
  save: (patch: PreferencePatch) => void;
  /** Checks it out and opens a thread there. It reports a failure itself. */
  checkout: (ref: PullRef, place: "worktree" | "checkout") => Promise<void>;
  /** Whether worktrees can be made here. */
  worktrees?: boolean;
};
const sorts = [
  ["updated", "Recently updated", Clock],
  ["newest", "Newest", CalendarArrowDown],
  ["oldest", "Oldest", CalendarArrowUp],
  ["comments", "Most comments", MessageSquare],
] as const;

export function PullRequests(props: PullProps) {
  const ws = useWorkspace();
  const { target, choose, thread, state, change, sidebar } = props;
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
  const [page, setPage] = useState<PullPage>();
  const [loading, busy] = useState(true);
  const [failure, fail] = useState("");
  const [request, load] = useState<{ after: string | null }>({ after: null });
  const [revision, refresh] = useState(0);
  const search = useRef<HTMLInputElement>(null);
  const shown = useRef<Omit<PullRef, "number"> | undefined>(target ?? undefined);
  const list = useRef<HTMLDivElement>(null);
  const selected = useRef<HTMLButtonElement>(null);
  const [width, resize] = useState(50);
  const count = Number(filters.state !== "open") + Number(filters.involvement !== "all");
  const views = state.pullViews ?? [];
  const linked = thread.pullRequests ?? [];
  function update(patch: Partial<PullFilters>) {
    setFilters({ ...filters, ...patch });
    setPage(undefined);
    load({ after: null });
    choose(null);
  }
  function back() {
    choose(null);
    requestAnimationFrame(() => (selected.current ?? search.current)?.focus());
  }
  // The detail is read after each change, so its row does not wait for the next list. A stack also
  // merges the rows of its other layers.
  const loaded = useCallback((item: PullDetail) => {
    function current(row: PullRow): PullRow {
      if (samePull(row, item)) return item;
      const layer = item.stack?.layers.find(({ number }) =>
        samePull(row, { repository: item.repository, number }),
      );
      return layer ? { ...row, state: layer.state, draft: layer.draft } : row;
    }
    setPage((prev) => prev && { ...prev, rows: prev.rows.map(current) });
  }, []);
  useEffect(() => {
    let current = true;
    busy(true);
    fail("");
    const timer = setTimeout(
      () => {
        ws.call("pulls", filters, request.after)
          .then((next) => {
            if (!current) return;
            shown.current = next;
            if (!request.after && list.current) list.current.scrollTop = 0;
            setPage((prev) => {
              if (!request.after || !prev || prev.repository !== next.repository) return next;
              const rows = new Map(prev.rows.map((row) => [row.number, row]));
              for (const row of next.rows) rows.set(row.number, row);
              return { ...next, rows: [...rows.values()] };
            });
          })
          .catch((e) => {
            if (current) fail(e.message);
          })
          .finally(() => {
            if (current) busy(false);
          });
      },
      filters.search && !request.after ? 280 : 0,
    );
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [filters, request]);
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.defaultPrevented || document.querySelector(".overlay, :popover-open")) return;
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
          <small>{page?.total?.toLocaleString()}</small>
          <span className="fill" />
          <Menu
            title="Linked pull requests"
            button={
              <>
                <MessagesSquare />
                Linked Items{linked.length > 0 && " · " + linked.length}
              </>
            }
          >
            <div className="pr-caption">{thread.title}</div>
            {linked.map((link) => (
              <div key={link.url} className="row">
                <button className="item" onClick={() => choose(link)}>
                  <Glyph item={link} />#{link.number} {link.title}
                </button>
                <button
                  data-tip
                  aria-label={"Unlink #" + link.number}
                  onClick={() =>
                    props.patch((t) => ({
                      ...withoutWatch(t, link),
                      pullRequests: t.pullRequests?.filter((other) => !samePull(link, other)),
                    }))
                  }
                >
                  <X />
                </button>
              </div>
            ))}
            {!linked.length && <p>No linked pull requests. Browse the project to link one.</p>}
          </Menu>
          <button data-tip aria-label="Close pull requests" onClick={() => choose(undefined)}>
            <X />
          </button>
        </div>
        <div className="scroll fill" ref={list}>
          <div className="pr-page">
            <div className="pr-tools">
              <label className="pr-search">
                {loading ? <LoaderCircle className="spin" /> : <Search />}
                <input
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
                />
                {filters.search && (
                  <button data-tip aria-label="Clear search" onClick={() => update({ search: "" })}>
                    <X />
                  </button>
                )}
              </label>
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
              <Menu
                title="Filter pull requests"
                button={
                  <>
                    <ListFilter />
                    Filters{count > 0 && " " + count}
                  </>
                }
              >
                <label>
                  State
                  <Select
                    label="State"
                    value={filters.state}
                    onChange={(state) => update({ state })}
                    options={[
                      ["open", "Open"],
                      ["closed", "Closed"],
                      ["merged", "Merged"],
                      ["all", "All"],
                    ]}
                  />
                </label>
                <label>
                  Involvement
                  <Select
                    label="Involvement"
                    value={filters.involvement}
                    onChange={(involvement) => update({ involvement })}
                    options={[
                      ["all", "Everyone"],
                      ["authored", "Opened by me"],
                      ["reviewing", "Review requested"],
                    ]}
                  />
                </label>
                <button onClick={() => update(defaults)}>Reset Filters</button>
              </Menu>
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
                    <button className="item" onClick={() => update(v.filters)}>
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
                  <input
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
                <div className="pr-caption">
                  {page
                    ? [page.service, page.host, page.repository].filter(Boolean).join(" · ")
                    : failure
                      ? "Unavailable"
                      : "Connecting…"}
                </div>
              </Menu>
              <button
                className="pr-icon"
                data-tip
                aria-label="Refresh pull requests"
                disabled={loading}
                onClick={() => {
                  load({ after: null });
                  refresh((n) => n + 1);
                }}
              >
                <RefreshCw />
              </button>
            </div>
            {page?.rows.map((item) => {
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
                message={(page ? "Showing the last pull requests loaded. " : "") + failure}
                retry={() => load({ ...request })}
              />
            ) : page && !page.rows.length ? (
              <div className="pr-status" role="status">
                {page.total ? "No matches in this repository." : "No pull requests match these filters."}
                {(count > 0 || filters.search) && (
                  <button onClick={() => update(defaults)}>Reset Filters</button>
                )}
              </div>
            ) : page && !page.next && (page.total ?? 0) > page.rows.length ? (
              <div className="pr-status">Narrow your search to see more results.</div>
            ) : null}
            {!loading && !failure && page?.next && (
              <button className="pr-more" onClick={() => load({ after: page.next })}>
                Load More
              </button>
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
          <PullInspector
            key={target.host + target.repository + "#" + target.number}
            {...props}
            target={target}
            revision={revision}
            loaded={loaded}
            back={back}
          />
        </>
      )}
    </section>
  );
}
