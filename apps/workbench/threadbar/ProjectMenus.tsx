// The project filter follows T3 Code's SidebarProjectScopeMenu, the picker its "New thread in..."
// palette view, and the button its SidebarThreadHeader.
import { useId, useLayoutEffect, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import {
  ArrowDown,
  ArrowUp,
  Check,
  Folder,
  FolderMinus,
  FolderPlus,
  Search,
  SquarePen,
} from "lucide-react";
import { Popover } from "../popover";
import type { ProjectActions } from "../workspace";
import { matchProjects, newThreadProject, pickerProjects, toggleScope } from "./model";
import { ProjectIcon } from "../projects/ProjectIcon";

const PAGE = 8;
const ADD = "add-project";
const ALL = "all";

type Row = { id: string; selected?: boolean; content: ReactNode };

// Focus stays in the search field, which names the highlighted row with aria-activedescendant.
function Picker(props: {
  anchor: HTMLElement;
  label: string;
  className?: string;
  heading?: string;
  footer?: ReactNode;
  multiple?: boolean;
  rows: (query: string) => Row[];
  /** The row highlighted when the popup opens. Typing highlights the first match. */
  start?: string;
  pick: (id: string, shift: boolean) => void;
  close: () => void;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [active, move] = useState(props.start);
  const rows = props.rows(query);
  const index = Math.max(
    0,
    rows.findIndex((row) => row.id === active),
  );
  useLayoutEffect(() => {
    document.getElementById(id + index)?.scrollIntoView({ block: "nearest" });
  }, [id, index]);
  return (
    <Popover
      anchor={props.anchor}
      align="start"
      label={props.label}
      className={"tb-picker " + (props.className ?? "")}
      onClose={props.close}
    >
      <div
        className="tb-pick-body"
        onContextMenu={(e) => {
          e.stopPropagation();
          if (!(e.target instanceof HTMLInputElement)) e.preventDefault();
        }}
      >
        <label className="tb-pick-search">
          <Search />
          <input
            type="text"
            role="combobox"
            aria-label="Search projects"
            aria-autocomplete="list"
            aria-expanded
            aria-controls={id}
            aria-activedescendant={rows.length ? id + index : undefined}
            placeholder="Search projects..."
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              move(undefined);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
              const last = rows.length - 1;
              const steps: Record<string, number | undefined> = {
                ArrowDown: index >= last ? 0 : index + 1,
                ArrowUp: index <= 0 ? last : index - 1,
                PageDown: Math.min(last, index + PAGE),
                PageUp: Math.max(0, index - PAGE),
              };
              const next = steps[e.key];
              if (next !== undefined) move(rows[next]?.id);
              else if (e.key === "Enter" && rows[index]) props.pick(rows[index].id, e.shiftKey);
              else return;
              e.preventDefault();
            }}
          />
        </label>
        {!rows.length && <p className="tb-pick-empty">No matching projects.</p>}
        <div
          id={id}
          role="listbox"
          aria-label="Projects"
          aria-multiselectable={props.multiple}
          className="tb-pick-list scroll"
          hidden={!rows.length}
        >
          {props.heading && (
            <div role="presentation" className="tb-pick-heading">
              {props.heading}
            </div>
          )}
          {rows.map((row, i) => (
            <div
              key={row.id}
              id={id + i}
              role="option"
              aria-selected={!!row.selected}
              data-active={i === index || undefined}
              onPointerMove={() => i !== index && move(row.id)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => props.pick(row.id, e.shiftKey)}
            >
              {row.content}
            </div>
          ))}
        </div>
        {props.footer}
      </div>
    </Popover>
  );
}

function Marked({ selected, children }: { selected: boolean; children: ReactNode }) {
  return (
    <span className="tb-pick-icon">
      {children}
      {selected && (
        <span className="tb-pick-check">
          <Check aria-hidden />
        </span>
      )}
    </span>
  );
}

/** Chooses the projects whose threads the sidebar lists. */
export function ProjectScopeMenu({
  projects,
  setScope,
}: {
  projects: ProjectActions;
  setScope: (ids: string[]) => void;
}) {
  const [anchor, open] = useState<HTMLButtonElement | null>(null);
  const { list, scope = [] } = projects;
  const scoped = list.filter((project) => scope.includes(project.id));
  const close = () => open(null);
  function pick(id: string, shift: boolean) {
    if (id === ADD) {
      flushSync(close);
      projects.add();
    } else if (shift && id !== ALL) setScope(toggleScope(scope, id));
    else {
      setScope(id === ALL ? [] : [id]);
      close();
    }
  }
  const rows = (query: string): Row[] => [
    ...(query.trim()
      ? []
      : [
          {
            id: ADD,
            content: (
              <>
                <FolderPlus />
                <span className="clip">Add project</span>
              </>
            ),
          },
          {
            id: ALL,
            selected: !scoped.length,
            content: (
              <>
                <Marked selected={!scoped.length}>
                  <Folder />
                </Marked>
                <span className="clip">All projects</span>
              </>
            ),
          },
        ]),
    ...matchProjects(list, query).map((project) => {
      const selected = scope.includes(project.id);
      return {
        id: project.id,
        selected,
        content: (
          <>
            <Marked selected={selected}>
              <ProjectIcon project={project} />
            </Marked>
            <span className="clip fill">{project.name}</span>
            <button
              type="button"
              className="tb-pick-action"
              tabIndex={-1}
              aria-hidden
              data-tip={"Remove " + project.name}
              onClick={(e) => {
                e.stopPropagation();
                flushSync(close);
                projects.remove(project.id);
              }}
            >
              <FolderMinus />
            </button>
          </>
        ),
      };
    }),
  ];
  return (
    <>
      <button
        data-tip
        aria-label={
          scoped.length ? "Projects: " + scoped.map((project) => project.name).join(", ") : "Projects"
        }
        aria-haspopup="dialog"
        aria-expanded={!!anchor}
        onClick={(e) => open(anchor ? null : e.currentTarget)}
      >
        {scoped.length > 1 ? (
          <span className="tb-scope-pair">
            {scoped.slice(0, 2).map((project) => (
              <ProjectIcon key={project.id} project={project} />
            ))}
          </span>
        ) : scoped[0] ? (
          <ProjectIcon project={scoped[0]} />
        ) : (
          <Folder />
        )}
      </button>
      {anchor && (
        <Picker
          anchor={anchor}
          label="Projects"
          multiple
          rows={rows}
          start={scoped[0]?.id ?? ALL}
          pick={pick}
          close={close}
        />
      )}
    </>
  );
}

/** Starts a thread. With several projects and no single one in scope, it asks for the project. */
export function NewThreadButton({
  projects,
  current,
  shortcut,
  start,
}: {
  projects: ProjectActions;
  /** The selected thread's project. */
  current?: string;
  /** The key that starts a thread in the selected thread's project. */
  shortcut?: string;
  start: (project: string) => void;
}) {
  const [anchor, open] = useState<HTMLButtonElement | null>(null);
  const { list } = projects;
  const choice = list.length > 1;
  const close = () => open(null);
  return (
    <>
      <button
        data-tip={
          choice
            ? "New Thread\nNew thread in current project: Shift+click" +
              (shortcut ? " (" + shortcut + ")" : "")
            : true
        }
        aria-label="New Thread"
        aria-keyshortcuts={choice ? undefined : shortcut?.replace("Ctrl", "Control")}
        aria-haspopup={choice ? "dialog" : undefined}
        aria-expanded={choice ? !!anchor : undefined}
        disabled={!list.length}
        onClick={(e) => {
          if (anchor) return close();
          const project = newThreadProject({
            shift: e.shiftKey,
            projects: list,
            scope: projects.scope,
            current,
          });
          if (project) start(project);
          else open(e.currentTarget);
        }}
      >
        <SquarePen />
      </button>
      {anchor && (
        <Picker
          anchor={anchor}
          label="New thread in"
          className="tb-thread-picker"
          heading="New thread in"
          rows={(query) =>
            matchProjects(pickerProjects(list, current), query, true).map((project) => ({
              id: project.id,
              content: (
                <>
                  <ProjectIcon project={project} />
                  <span className="tb-pick-text">
                    <span className="clip">{project.name}</span>
                    <small className="clip">
                      {project.id === current && "Current · "}
                      {project.root}
                    </small>
                  </span>
                </>
              ),
            }))
          }
          footer={
            <div className="tb-pick-footer">
              <span>
                <kbd>
                  <ArrowUp />
                </kbd>
                <kbd>
                  <ArrowDown />
                </kbd>
                Navigate
              </span>
              <span>
                <kbd>Esc</kbd>
                Close
              </span>
            </div>
          }
          pick={(id) => {
            flushSync(close);
            start(id);
          }}
          close={close}
        />
      )}
    </>
  );
}
