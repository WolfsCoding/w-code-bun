// The project filter follows T3 Code's SidebarProjectScopeMenu, the picker its "New thread in..."
// palette view, and the button its SidebarThreadHeader.
import { useId, useLayoutEffect, useState, type ComponentProps, type ReactNode } from "react";
import { flushSync } from "react-dom";
import {
  ArrowDown,
  ArrowUp,
  Check,
  Folder,
  FolderMinus,
  FolderPlus,
  Pin,
  PinOff,
  Search,
  Settings,
  SquarePen,
} from "lucide-react";
import type { Project } from "../../../packages/protocol";
import { Popover } from "../popover";
import { keepOrder } from "../projects/model";
import { ProjectIcon } from "../projects/ProjectIcon";
import { shortcutText } from "../ui/shortcut";
import type { ProjectActions } from "../workspace";
import { ariaKey, commandOf } from "../../../packages/preferences/keys";
import { jumpIndex, matchProjects, newThreadProject, pickerProjects, toggleScope } from "./model";

const PAGE = 8;
const ADD = "add-project";
const ALL = "all";

type Row = { id: string; selected?: boolean; content: ReactNode; project?: Project };

// A button on a row. The search field keeps the focus and has a shortcut for each of them.
function RowAction({ run, ...rest }: { run: () => void } & ComponentProps<"button">) {
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-hidden
      {...rest}
      className={"tb-pick-action " + (rest.className ?? "")}
      onClick={(e) => {
        e.stopPropagation();
        run();
      }}
    />
  );
}

// Focus stays in the search field, which names the highlighted row with aria-activedescendant.
function Picker(props: {
  projects: ProjectActions;
  anchor: HTMLElement;
  label: string;
  className?: string;
  heading?: string;
  footer?: ReactNode;
  multiple?: boolean;
  /** Ctrl+1 to Ctrl+9 pick a row by its place. */
  jumps?: boolean;
  rows: (query: string) => Row[];
  /** The row highlighted when the popup opens. Typing highlights the first match. */
  start?: string;
  pick: (id: string, shift: boolean) => void;
  close: () => void;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [active, move] = useState(props.start);
  // A pin moves its row the next time the popup opens, not under the pointer.
  const [order] = useState(() => props.rows("").map((row) => row.id));
  const rows = keepOrder(props.rows(query), order);
  const togglePin = ({ id, pinned }: Project) => props.projects.update(id, { pinned: !pinned });
  function openSettings(project: Project) {
    flushSync(props.close);
    props.projects.settings(project.id);
  }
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
              if (e.nativeEvent.isComposing) return;
              const project = rows[index]?.project;
              if (project && commandOf(e) === "pinThread") {
                e.preventDefault();
                if (!e.repeat) togglePin(project);
                return;
              }
              if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
                e.preventDefault();
                if (project) openSettings(project);
                return;
              }
              const jump = props.jumps ? jumpIndex(e) : undefined;
              if (jump !== undefined) {
                e.preventDefault();
                e.stopPropagation();
                if (rows[jump]) props.pick(rows[jump].id, false);
                return;
              }
              if (e.ctrlKey || e.metaKey || e.altKey) return;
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
              onContextMenu={() => row.project && openSettings(row.project)}
            >
              {row.content}
              {props.jumps && i < 9 && <kbd>Ctrl+{i + 1}</kbd>}
              {row.project && (
                <>
                  <RowAction
                    data-tip={"Project settings for " + row.project.name}
                    aria-keyshortcuts="Shift+F10"
                    run={() => openSettings(row.project!)}
                  >
                    <Settings />
                  </RowAction>
                  <RowAction
                    className="tb-pick-pin"
                    data-pinned={row.project.pinned}
                    data-tip={(row.project.pinned ? "Unpin " : "Pin ") + row.project.name}
                    aria-keyshortcuts={ariaKey("pinThread")}
                    run={() => togglePin(row.project!)}
                  >
                    <Pin />
                    {row.project.pinned && <PinOff />}
                  </RowAction>
                </>
              )}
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
        project,
        selected,
        content: (
          <>
            <Marked selected={selected}>
              <ProjectIcon project={project} />
            </Marked>
            <span className="clip fill">{project.name}</span>
            <RowAction
              data-tip={"Remove " + project.name}
              run={() => {
                flushSync(close);
                projects.remove(project.id);
              }}
            >
              <FolderMinus />
            </RowAction>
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
          projects={projects}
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
              (shortcut ? " (" + shortcutText(shortcut) + ")" : "")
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
          projects={projects}
          anchor={anchor}
          label="New thread in"
          className="tb-thread-picker"
          heading="New thread in"
          jumps
          rows={(query) =>
            matchProjects(pickerProjects(list, current), query, true).map((project) => ({
              id: project.id,
              project,
              content: (
                <>
                  <ProjectIcon project={project} />
                  <span className="tb-pick-text fill">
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
