import { useState } from "react";
import {
  ArrowDownUp,
  Bookmark,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleDot,
  ListFilter,
  Users,
  Tag,
  User,
  Trash2,
  Plus,
  Clock,
  CalendarArrowDown,
  Search,
  X,
} from "lucide-react";
import {
  defaultFilters,
  type IssueFilters,
  type IssuePreferences,
} from "../../../packages/issues/types";
import { Candidates, Pop } from "./common";

type Props = {
  prefs: IssuePreferences;
  save: (patch: Partial<IssuePreferences>) => void;
  repository?: string;
};
const stateNames = { open: "Open", closed: "Closed", all: "All" };
const whoNames = {
  all: "Everyone",
  assigned: "Assigned to me",
  authored: "Opened by me",
  mentioned: "Mentioning me",
};

function FilterMenu({
  filters: f,
  update,
  repository,
  close,
}: {
  filters: IssueFilters;
  update: (p: Partial<IssueFilters>) => void;
  repository?: string;
  close: () => void;
}) {
  const [page, show] = useState("");
  const menu = [
    ["State", stateNames[f.status], CircleDot],
    ["Involvement", whoNames[f.who], Users],
    ["Labels", f.labels.join(", "), Tag],
    ["Assignee", f.assignee, User],
  ] as const;
  if (!page)
    return (
      <>
        {menu.map(([name, value, Icon]) => (
          <button
            key={name}
            onClick={() => show(name)}
            disabled={!repository && (name === "Labels" || name === "Assignee")}
          >
            <Icon />
            {name}
            <small className="fill clip">{value}</small>
            <ChevronRight />
          </button>
        ))}
        <button
          onClick={() => {
            update(defaultFilters);
            close();
          }}
        >
          Reset filters
        </button>
      </>
    );
  const kind = page === "Labels" ? "labels" : "assignees";
  return (
    <>
      <button onClick={() => show("")}>
        <ChevronLeft />
        {page}
      </button>
      {page === "State" || page === "Involvement"
        ? Object.entries(page === "State" ? stateNames : whoNames).map(([key, label]) => (
            <button
              key={key}
              aria-pressed={key === (page === "State" ? f.status : f.who)}
              onClick={() => {
                update(
                  page === "State"
                    ? { status: key as IssueFilters["status"] }
                    : { who: key as IssueFilters["who"] },
                );
                close();
              }}
            >
              {label}
            </button>
          ))
        : repository && (
            <Candidates
              repository={repository}
              kind={kind}
              selected={kind === "labels" ? f.labels : [f.assignee].filter(Boolean)}
              onPick={(name) => {
                if (kind === "labels")
                  update({
                    labels: f.labels.includes(name)
                      ? f.labels.filter((n) => n !== name)
                      : [...f.labels, name].slice(0, 20),
                  });
                else {
                  update({ assignee: name === f.assignee ? "" : name });
                  close();
                }
              }}
            />
          )}
    </>
  );
}

export function IssueControls({ prefs, save, repository }: Props) {
  const { filters: f, views } = prefs;
  const [name, setName] = useState("");
  const update = (patch: Partial<IssueFilters>) => save({ filters: { ...f, ...patch } });
  const count =
    Number(f.status !== "open") + Number(f.who !== "all") + f.labels.length + Number(!!f.assignee);
  const active = views.find((v) => JSON.stringify(v.filters) === JSON.stringify(f));
  return (
    <>
      <div className="is-search row">
        <Search />
        <input
          placeholder="Search issues"
          aria-label="Search issues"
          maxLength={200}
          value={f.q}
          onChange={(e) => update({ q: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === "Escape") update({ q: "" });
          }}
        />
        {f.q && (
          <button aria-label="Clear search" onClick={() => update({ q: "" })}>
            <X />
          </button>
        )}
      </div>
      <Pop
        buttonClass="is-tool"
        label="Sort issues"
        trigger={
          <>
            <ArrowDownUp />
            Sort
            <ChevronDown />
          </>
        }
      >
        {(close) => (
          <>
            <button
              aria-pressed={f.order === "updated"}
              onClick={() => {
                update({ order: "updated" });
                close();
              }}
            >
              <Clock />
              Recently updated
            </button>
            <button
              aria-pressed={f.order === "created"}
              onClick={() => {
                update({ order: "created" });
                close();
              }}
            >
              <CalendarArrowDown />
              Newest
            </button>
          </>
        )}
      </Pop>
      <Pop
        buttonClass="is-tool"
        label="Filters"
        trigger={
          <>
            <ListFilter />
            Filters{count > 0 && <small>{count}</small>}
          </>
        }
      >
        {(close) => <FilterMenu filters={f} {...{ update, repository, close }} />}
      </Pop>
      <Pop
        buttonClass="is-tool"
        label="Saved issue views"
        trigger={
          <>
            <Bookmark />
            <span className="clip">{active?.name ?? "Views"}</span>
            <ChevronDown />
          </>
        }
      >
        {(close) => (
          <>
            {views.map((v) => (
              <div className="row" key={v.name}>
                <button
                  className="fill"
                  aria-pressed={v === active}
                  onClick={() => {
                    save({ filters: v.filters });
                    close();
                  }}
                >
                  <span className="clip">{v.name}</span>
                </button>
                <button
                  aria-label={"Delete " + v.name}
                  onClick={() => save({ views: views.filter((other) => other !== v) })}
                >
                  <Trash2 />
                </button>
              </div>
            ))}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!name.trim()) return;
                save({ views: [...views, { name: name.trim(), filters: f }] });
                setName("");
                close();
              }}
            >
              <input
                aria-label="View name"
                placeholder="View name"
                maxLength={60}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <button
                disabled={
                  !name.trim() || views.some((v) => v.name.toLowerCase() === name.trim().toLowerCase())
                }
              >
                <Plus />
                Save current view
              </button>
            </form>
          </>
        )}
      </Pop>
    </>
  );
}
