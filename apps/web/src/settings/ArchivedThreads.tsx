// Adapted from T3 Code's ArchivedThreadsPanel. See licenses/t3code.txt.
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Info, Thread } from "@w-code/contracts";
import { Archive, LoaderCircle, Search, Trash2, X } from "@w-code/icons";
import type { Preferences } from "@w-code/preferences";
import { ScopeBar, type ScopeBarProps } from "./ScopeBar";
import { useArchive } from "./useArchive";
import { ProjectIcon } from "../projects/ProjectIcon";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "../ui/dialogs";
import { ActionMenu } from "../ui/popover";
import { Notices, useNotices } from "../ui/Notices";
import { SearchField } from "../ui/TextField";
import { archiveGroups, type ArchiveItem } from "./archive";
import "./archive.css";

type Props = {
  scopeBar: ScopeBarProps;
  info: Info;
  preferences: Preferences;
  threads: Thread[];
  restore: (id: string) => void;
  remove: (id: string) => Promise<void>;
};
type Action = "unarchive" | "delete";
const chunkSize = 50;
const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

function Empty({ search = false }: { search?: boolean }) {
  const Icon = search ? Search : Archive;
  return (
    <div className="archive-empty" role={search ? "status" : undefined}>
      <div className="archive-media">
        <span>
          <Icon />
        </span>
      </div>
      <div>
        <h2>{search ? "No matching archived threads" : "No archived threads"}</h2>
        <p>
          {search
            ? "Try another title, project, or environment."
            : "Threads you archive stay here and can be restored at any time."}
        </p>
      </div>
      {!search && (
        <div className="archive-tiles">
          <div>
            <span>
              <Archive />
              Archive a thread
            </span>
            <p>From its menu in the sidebar.</p>
          </div>
          <div>
            <span>
              <svg
                aria-hidden
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="m2 12 5 5L17 7m-6 9 2 2L23 8" />
              </svg>
              Settled threads
            </span>
            <p>Cleared from Settled.</p>
          </div>
        </div>
      )}
    </div>
  );
}

// Preserve measured space for distant rows, including titles that wrap in a narrow pane.
function Chunk({ count, first, render }: { count: number; first: number; render: () => ReactNode }) {
  const node = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(first < chunkSize);
  const height = useRef(67);
  useEffect(() => {
    const element = node.current!;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.boundingClientRect.height) height.current = entry.boundingClientRect.height / count;
        setNear(entry.isIntersecting);
      },
      { root: element.closest(".pref-scroll"), rootMargin: "1200px 0px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [count]);
  return (
    <div ref={node} style={near ? undefined : { height: height.current * count }}>
      {near && render()}
    </div>
  );
}

function RelativeTime({ time }: { time: number }) {
  const [now, setNow] = useState(Date.now);
  const elapsed = Math.max(0, now - time);
  const unit = elapsed < 3_600_000 ? 60_000 : elapsed < 86_400_000 ? 3_600_000 : 86_400_000;
  const count = Math.floor(elapsed / unit);
  const next = time + (count + 1) * unit;
  useEffect(() => {
    const timer = setTimeout(() => setNow(Date.now()), Math.min(next - Date.now(), 86_400_000));
    return () => clearTimeout(timer);
  }, [next, now]);
  if (!count) return "just now";
  if (unit === 60_000) return `${count}m ago`;
  if (unit === 3_600_000) return `${count}h ago`;
  return `${count}d ago`;
}

function ArchiveRow({
  thread,
  busy,
  act,
  multiple,
}: {
  multiple: boolean;
  thread: ArchiveItem;
  busy: boolean;
  act: (action: Action) => void;
}) {
  const [menu, open] = useState<{ x: number; y: number }>();
  const { title } = thread;
  return (
    <div
      className="pref-row"
      onContextMenu={(event) => {
        event.preventDefault();
        if (!busy) open({ x: event.clientX, y: event.clientY });
      }}
    >
      <div>
        <h3>
          <span dir="auto">{title}</span>
        </h3>
        <p>
          {multiple && thread.label + " · "}
          Archived <RelativeTime time={thread.archivedAt ?? thread.updated} /> · Created{" "}
          <RelativeTime time={thread.createdAt ?? thread.updated} />
        </p>
      </div>
      <div className="pref-control">
        <Button
          size="icon-sm"
          variant="outline"
          data-tip="Unarchive"
          aria-label={`Unarchive ${title}`}
          disabled={busy}
          onClick={() => act("unarchive")}
        >
          <svg
            aria-hidden
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <rect x="2" y="3" width="20" height="5" rx="1" />
            <path d="M4 8v11q0 2 2 2h12q2 0 2-2V8m-10 4 4 5m0-5-4 5" />
          </svg>
        </Button>
        <Button
          size="icon-sm"
          variant="outline"
          className="archive-delete"
          data-tip="Delete"
          aria-label={`Delete ${title}`}
          disabled={busy}
          onClick={() => act("delete")}
        >
          <Trash2 />
        </Button>
      </div>
      {menu && (
        <ActionMenu
          label={title}
          anchor={menu}
          align="start"
          onClose={() => open(undefined)}
          items={[
            { label: "Unarchive", action: () => act("unarchive"), disabled: busy },
            { label: "Delete", action: () => act("delete"), destructive: true, disabled: busy },
          ]}
        />
      )}
    </div>
  );
}

export function ArchivedThreads({ scopeBar, info, preferences, threads, restore, remove }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [query, search] = useState("");
  const [deleting, confirm] = useState<ArchiveItem>();
  const pending = useRef(new Set<string>());
  const [busy, setBusy] = useState(new Set<string>());
  const notices = useNotices();
  const { bar, selected, entries, multiple, logical, edit, loading, error } = useArchive(
    scopeBar,
    info,
    preferences,
    threads,
  );
  const groups = archiveGroups(selected, entries, query, multiple, logical);
  const hasRows = entries.length > 0;

  function clear() {
    search("");
    input.current?.focus();
  }
  async function run(thread: ArchiveItem, action: Action) {
    const { id, key } = thread;
    if (pending.current.has(key)) return;
    pending.current.add(key);
    setBusy(new Set(pending.current));
    try {
      if (thread.stored) await edit(thread, action);
      else if (action === "delete") await remove(id);
      else restore(id);
    } catch (error) {
      const label = action === "delete" ? "Failed to delete thread" : "Failed to unarchive thread";
      notices.report(label + " · " + reason(error));
    } finally {
      pending.current.delete(key);
      setBusy(new Set(pending.current));
    }
  }

  return (
    <>
      {!!bar.groups.length && <ScopeBar {...bar} />}
      <div
        id="pref-archive"
        onKeyDown={(event) => {
          if (!hasRows) return;
          if (
            event.key !== "Escape" ||
            event.defaultPrevented ||
            event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey
          )
            return;
          if (event.nativeEvent.isComposing || event.keyCode === 229) {
            event.stopPropagation();
            event.preventDefault();
            return;
          }
          if (!query && !event.repeat) return;
          event.preventDefault();
          event.stopPropagation();
          clear();
        }}
        tabIndex={-1}
        className={!hasRows && !loading && !error ? "archive-blank" : undefined}
      >
        {(hasRows || (!loading && !error)) && <h2 className="pref-hidden">Archived threads</h2>}
        {hasRows ? (
          <SearchField
            ref={input}
            role="searchbox"
            enterKeyHint="search"
            placeholder="Search archived threads"
            aria-label="Search archived threads"
            value={query}
            onChange={(event) => search(event.currentTarget.value)}
          >
            {query && (
              <Button variant="muted" size="icon-micro" aria-label="Clear search" onClick={clear}>
                <X />
              </Button>
            )}
          </SearchField>
        ) : loading || error ? (
          <div role={loading ? "status" : "alert"}>
            <div className="pref-heading">
              <h2>Archived threads</h2>
            </div>
            <div className="pref-group">
              <div className="pref-row">
                <div>
                  <h3>
                    {loading ? <LoaderCircle className="spin" /> : <Archive />}
                    {loading ? "Loading archived threads" : "Could not load archived threads"}
                  </h3>
                  <p>{loading ? "Checking connected environments." : error}</p>
                </div>
              </div>
            </div>
          </div>
        ) : (
          <Empty />
        )}
      </div>
      <Notices notices={notices} shown={[]} asking={() => false} open={() => {}} />
      {error && hasRows && <p role="alert">Could not load archived threads · {error}</p>}
      {hasRows && !groups.length && <Empty search />}
      {groups.map(({ project, threads, first }) => (
        <section key={project.id}>
          <div className="pref-heading">
            <h2>
              <ProjectIcon project={project} />
              <span dir="auto">{project.name}</span>
            </h2>
          </div>
          <div className="pref-group archive-list">
            {Array.from({ length: Math.ceil(threads.length / chunkSize) }, (_, index) => {
              const start = index * chunkSize;
              const rows = threads.slice(start, start + chunkSize);
              return (
                <Chunk
                  key={index}
                  count={rows.length}
                  first={first + start}
                  render={() =>
                    rows.map((thread) => (
                      <ArchiveRow
                        key={thread.key}
                        thread={thread}
                        multiple={multiple}
                        busy={thread.readOnly || busy.has(thread.key) || deleting?.key === thread.key}
                        act={(action) =>
                          action === "delete" && preferences.confirmDelete
                            ? confirm(thread)
                            : void run(thread, action)
                        }
                      />
                    ))
                  }
                />
              );
            })}
          </div>
        </section>
      ))}
      {deleting && (
        <ConfirmDialog
          close={() => confirm(undefined)}
          dialog={{
            title: "Delete thread?",
            description: `“${deleting.title}” and its turn history will be removed. This cannot be undone.`,
            confirmLabel: "Delete",
            destructive: true,
            onConfirm: () => run(deleting, "delete"),
          }}
        />
      )}
    </>
  );
}
