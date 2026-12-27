// The project filter follows T3 Code's SidebarProjectScopeMenu, the picker its "New thread in..."
// palette view, and the button its SidebarThreadHeader.
import { useId, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { createPortal, flushSync } from "react-dom";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Check,
  ChevronDown,
  Folder,
  FolderPlus,
  MessageSquare,
  Pin,
  PinOff,
  Search,
  Settings,
  SquarePen,
} from "@w-code/icons";
import type { Project } from "@w-code/contracts";
import { Modal, Popover } from "../ui/dialogs";
import { useOptionScroll } from "../ui/useOptionScroll";
import { keepOrder } from "../projects/model";
import type { ProjectGroup } from "../projects/order";
import { ProjectIcon } from "../projects/ProjectIcon";
import { Keys } from "../ui/Keys";
import type { ProjectActions } from "../app/workspace";
import { ariaKey, commandOf, shownKey } from "@w-code/preferences/keys";
import {
  jumpIndex,
  matchProjects,
  newThreadNoProjectIndex,
  newThreadProject,
  pickerProjects,
  toggleScope,
} from "./model";

const PAGE = 8;
const ADD = "add-project";
const ALL = "all";

export type Row = { id: string; selected?: boolean; content: ReactNode; project?: Project };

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

type Choices = {
  projects: ProjectActions;
  multiple?: boolean;
  /** Settings are open already, so the rows do not lead there. */
  inSettings?: boolean;
  rows: (query: string) => Row[];
  /** The row highlighted when the popup opens. Typing highlights the first match. */
  start?: string;
  /** `add` keeps the rows that are selected already, where the picker takes several. */
  pick: (id: string, add: boolean) => void;
  close: () => void;
};

export function Picker(
  props: Choices & { anchor: HTMLElement; align?: "center"; label: string; className?: string },
) {
  return (
    <Popover
      anchor={props.anchor}
      align={props.align ?? "start"}
      label={props.label}
      className={"tb-picker " + (props.className ?? "")}
      onClose={props.close}
    >
      <ProjectChoices {...props} />
    </Popover>
  );
}

// Both surfaces keep focus in the search field and name the highlighted row with aria-activedescendant.
function ProjectChoices(props: Choices & { back?: () => void }) {
  const SearchRow = props.back ? "div" : "label";
  const id = useId();
  const [query, setQuery] = useState("");
  const [active, move] = useState(props.start);
  // A pin moves its row the next time the popup opens, not under the pointer.
  const [order] = useState(() => props.rows("").map((row) => row.id));
  const rows = keepOrder(props.rows(query), order);
  // T3 numbers only visible project rows. "No project" keeps its own shortcut.
  const jumps = props.back ? rows.filter((row) => row.project).slice(0, 9) : [];
  const togglePin = ({ id, pinned }: Project) => props.projects.update(id, { pinned: !pinned });
  function openSettings(project: Project) {
    if (props.inSettings) return;
    flushSync(props.close);
    props.projects.settings(project.id);
  }
  const index = Math.max(
    0,
    rows.findIndex((row) => row.id === active),
  );
  const hover = useOptionScroll(rows.length ? id + index : undefined, move, query);
  return (
    <div
      className="tb-pick-body"
      onContextMenu={(e) => {
        e.stopPropagation();
        if (!(e.target instanceof HTMLInputElement)) e.preventDefault();
      }}
    >
      <SearchRow className={props.back ? "wc-command-input" : "tb-pick-search"}>
        {props.back ? (
          <button type="button" aria-label="Back" onClick={props.back}>
            <ArrowLeft />
          </button>
        ) : (
          <Search />
        )}
        <input
          type="text"
          role="combobox"
          aria-label="Search projects"
          aria-autocomplete="list"
          aria-expanded
          aria-controls={id}
          aria-activedescendant={rows.length ? id + index : undefined}
          data-initial-focus={!!props.back || undefined}
          placeholder={props.back ? "Search..." : "Search projects..."}
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            move(undefined);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
            if (props.back && e.key === "Backspace" && !query) {
              e.preventDefault();
              if (!e.repeat) props.back();
              return;
            }
            const command = commandOf(e);
            if (props.back && command === "newThreadWithoutProject") {
              const scratch = rows.find((row) => row.id === props.projects.scratch);
              if (scratch && !e.repeat) props.pick(scratch.id, false);
              e.preventDefault();
              return;
            }
            const project = rows[index]?.project;
            if (project && command === "pinThread") {
              e.preventDefault();
              if (!e.repeat) togglePin(project);
              return;
            }
            if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
              e.preventDefault();
              if (project) openSettings(project);
              return;
            }
            const jump = props.back ? jumpIndex(e) : undefined;
            if (jump !== undefined) {
              e.preventDefault();
              e.stopPropagation();
              if (jumps[jump] && !e.repeat) props.pick(jumps[jump].id, false);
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
      </SearchRow>
      {!rows.length && (
        <p className="tb-pick-empty" role="status">
          No matching projects.
        </p>
      )}
      <div
        id={id}
        role="listbox"
        aria-label="Projects"
        aria-multiselectable={props.multiple}
        className="tb-pick-list scroll"
        hidden={!rows.length}
      >
        {props.back && (
          <div role="presentation" className="wc-heading">
            Projects
          </div>
        )}
        {rows.map((row, i) => (
          <div
            key={row.id}
            id={id + i}
            role="option"
            aria-selected={props.back ? i === index : !!row.selected}
            data-active={i === index || undefined}
            onPointerMove={(e) => hover(e, row.id)}
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => props.pick(row.id, e.shiftKey)}
            onContextMenu={() => row.project && openSettings(row.project)}
          >
            {row.content}
            {row.project && (
              <>
                {!props.inSettings && !props.back && (
                  <RowAction
                    data-tip={"Project settings for " + row.project.name}
                    aria-keyshortcuts="Shift+F10"
                    run={() => openSettings(row.project!)}
                  >
                    <Settings />
                  </RowAction>
                )}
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
            {jumps.includes(row) && <Keys keys={`Ctrl+${jumps.indexOf(row) + 1}`} />}
          </div>
        ))}
      </div>
    </div>
  );
}

// The badge marks a selected row, so a shaded one is always the highlighted one.
function Mark({ selected, children }: { selected: boolean; children: ReactNode }) {
  return (
    <span className="tb-pick-mark">
      {children}
      {selected && (
        <span className="tb-pick-badge" aria-hidden>
          <Check />
        </span>
      )}
    </span>
  );
}

const idsOf = (projects: readonly Project[]) => projects.map(({ id }) => id);
/** The projects that stand for the groups in scope. */
const leadsOf = (groups: readonly ProjectGroup[], scope: readonly string[]) =>
  groups.flatMap((group) => (group.some(({ id }) => scope.includes(id)) ? [group[0]] : []));

/** Chooses the projects in scope: one, all, or several with Shift. */
function ScopePicker({
  projects,
  anchor,
  only,
  several,
  close,
}: {
  projects: ProjectActions;
  anchor: HTMLElement;
  only: (id: string) => void;
  /** An empty list is every project. */
  several: (ids: string[]) => void;
  close: () => void;
}) {
  const { groups, scope = [] } = projects;
  const groupOf = (id: string) => groups.find(([lead]) => lead.id === id) ?? [];
  const isScoped = (group: readonly Project[]) => group.some(({ id }) => scope.includes(id));
  const row = (id: string, icon: ReactNode, name: string, project?: Project): Row => {
    const selected = project ? isScoped(groupOf(id)) : !scope.length;
    return {
      id,
      project,
      selected,
      content: (
        <>
          <Mark selected={selected}>{icon}</Mark>
          <span className="clip fill">{name}</span>
        </>
      ),
    };
  };
  const add: Row = {
    id: ADD,
    content: (
      <>
        <FolderPlus />
        <span className="clip fill">Add project</span>
      </>
    ),
  };
  return (
    <Picker
      projects={projects}
      anchor={anchor}
      label="Projects"
      multiple
      rows={(query) => [
        ...(query.trim() ? [] : [add, row(ALL, <Folder />, "All projects")]),
        ...groups.flatMap(([project, ...rest]) =>
          matchProjects([project, ...rest], query).length
            ? row(project.id, <ProjectIcon project={project} />, project.name, project)
            : [],
        ),
      ]}
      start={groups.find(isScoped)?.[0].id ?? ALL}
      pick={(id, shift) => {
        if (shift && id !== ADD && id !== ALL) return several(toggleScope(scope, idsOf(groupOf(id))));
        flushSync(close);
        if (id === ADD) projects.add();
        else if (id === ALL) several([]);
        else only(id);
      }}
      close={close}
    />
  );
}

/** The title bar's project button. It names the projects in scope and switches to others. */
export function ProjectSwitcher({ projects }: { projects: ProjectActions }) {
  const [anchor, open] = useState<HTMLButtonElement | null>(null);
  const { list, groups, scope = [] } = projects;
  const scoped = groups.length === 1 ? [groups[0][0]] : leadsOf(groups, scope);
  const [lead, ...others] = scoped;
  const names = scoped.map((project) => project.name).join(", ");
  const label = lead ? (others.length ? "Projects: " : "Project: ") + names : "All projects";
  return (
    <>
      <button
        className="wc-project"
        data-tip={(others.length ? label : "Switch project") + "\nSelect several: Shift+click"}
        aria-label={list.length ? label : "Select a project"}
        aria-haspopup="dialog"
        aria-expanded={!!anchor}
        onClick={(e) => open(anchor ? null : e.currentTarget)}
      >
        {lead ? <ProjectIcon project={lead} /> : <Folder />}
        <span className="clip">{lead?.name ?? (list.length ? "All projects" : "Select a project")}</span>
        {others.length > 0 && <span className="muted">+{others.length}</span>}
        <ChevronDown />
      </button>
      {anchor && (
        <ScopePicker
          {...{ projects, anchor }}
          only={projects.open}
          several={projects.choose}
          close={() => open(null)}
        />
      )}
    </>
  );
}

/**
 * An empty chat's heading, T3 Code's DraftHeroHeadline. It names the project, if there is one, on
 * a line of its own when the sentence is too long. Another project takes the unsent message along.
 */
export function DraftHeading({
  projects,
  current,
  moveTo,
}: {
  projects: ProjectActions;
  current: string;
  /** Without a project it asks for one to add. */
  moveTo: (project?: string) => void;
}) {
  const [anchor, open] = useState<HTMLButtonElement | null>(null);
  const { scratch } = projects;
  const list = projects.list.filter((project) => project.id !== scratch);
  const shown = list.find((project) => project.id === current);
  const close = () => open(null);
  const rows = (query: string): Row[] => [
    ...matchProjects(pickerProjects(list, current), query).map((project) => ({
      id: project.id,
      project,
      selected: project === shown,
      content: (
        <>
          <ProjectIcon project={project} />
          <span className="clip fill">{project.name}</span>
        </>
      ),
    })),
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
        ]),
  ];
  const trigger = (
    <button
      className="tb-draft-project"
      data-tip={shown?.root}
      aria-haspopup="dialog"
      aria-expanded={!!anchor}
      onClick={(e) => open(anchor ? null : e.currentTarget)}
    >
      {current === scratch ? "No project" : shown?.name}
    </button>
  );
  const sentence = `What should we build in ${shown?.name}?`;
  const measure = useRef<HTMLSpanElement>(null);
  const [fits, setFits] = useState(true);
  useLayoutEffect(() => {
    const text = measure.current;
    const box = text?.parentElement;
    if (!text || !box) return;
    const update = () => setFits(text.offsetWidth <= box.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(box);
    observer.observe(text);
    return () => observer.disconnect();
  }, [current === scratch]);
  return (
    <>
      {current === scratch ? (
        <>
          <h1>What should we work on?</h1>
          <p>{trigger}</p>
        </>
      ) : (
        <>
          {/* The whole sentence in one line, whichever of the two layouts shows. */}
          <span ref={measure} className="chat-intro-measure" data-text={sentence} aria-hidden />
          <h1 data-stacked={!fits || undefined}>
            <span>{fits ? "What should we build in " : "What should we build? "}</span>
            <span>
              {trigger}
              {fits && "?"}
            </span>
          </h1>
          {scratch && (
            <p>
              <button className="tb-draft-project tb-draft-none" onClick={() => moveTo(scratch)}>
                or start without a project
              </button>
            </p>
          )}
        </>
      )}
      {anchor && (
        <Picker
          projects={projects}
          anchor={anchor}
          align="center"
          label="Choose a project"
          rows={rows}
          start={current}
          pick={(id) => {
            flushSync(close);
            if (id === ADD) moveTo();
            else if (id !== current) moveTo(id);
          }}
          close={close}
        />
      )}
    </>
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
  const { scope = [] } = projects;
  const scoped = leadsOf(projects.groups, scope);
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
        <ScopePicker
          {...{ projects, anchor }}
          only={(id) => setScope(idsOf(projects.groups.find(([lead]) => lead.id === id) ?? []))}
          several={setScope}
          close={() => open(null)}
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
  commands,
  environment,
}: {
  projects: ProjectActions;
  current?: string;
  shortcut?: string;
  start: (project: string) => void;
  commands: () => void;
  environment: string;
}) {
  const [host, open] = useState<HTMLElement | null>(null);
  const { list } = projects;
  const choice = list.length > 1;
  const close = () => open(null);
  return (
    <>
      <button
        data-tip={
          choice
            ? "New Thread\nNew thread in current project: Shift+click" + (shortcut ? " or" : "")
            : true
        }
        data-tip-keys={(choice && shortcut) || undefined}
        aria-label="New Thread"
        aria-keyshortcuts={choice ? undefined : shortcut?.replace("Ctrl", "Control")}
        aria-haspopup={choice ? "dialog" : undefined}
        aria-expanded={choice ? !!host : undefined}
        disabled={!list.length}
        onClick={(e) => {
          const project = newThreadProject({
            shift: e.shiftKey,
            projects: list,
            scope: projects.scope,
            current,
          });
          if (project) start(project);
          else open(e.currentTarget.closest<HTMLElement>(".workbench") ?? document.body);
        }}
      >
        <SquarePen />
      </button>
      {host &&
        createPortal(
          <Modal label="New thread in" className="wc-palette tb-picker tb-thread-picker" close={close}>
            <ProjectChoices
              projects={projects}
              rows={(query) => newThreadRows(projects, current, environment, query)}
              back={() => {
                flushSync(close);
                commands();
              }}
              pick={(id) => {
                flushSync(close);
                start(id);
              }}
              close={close}
            />
            <div className="wc-command-help">
              <span>
                <kbd>
                  <ArrowUp />
                </kbd>
                <kbd>
                  <ArrowDown />
                </kbd>{" "}
                Navigate
              </span>
              <span>
                <kbd>Backspace</kbd> Back
              </span>
              <span>
                <kbd>Esc</kbd> Close
              </span>
            </div>
          </Modal>,
          host,
        )}
    </>
  );
}

// T3 Code's CommandPaletteProjectItems: the current folder leads, with the machine and path beneath.
function newThreadRows(
  projects: ProjectActions,
  current: string | undefined,
  environment: string,
  query: string,
): Row[] {
  const { list, scratch } = projects;
  const ordered = pickerProjects(list, current);
  const targets = ordered.filter((project) => project.id !== scratch);
  const term = query.trim().toLowerCase();
  const matches = environment.toLowerCase().includes(term)
    ? targets
    : matchProjects(targets, term, true);
  const rows: Row[] = matches.map((project) => ({
    id: project.id,
    project,
    content: (
      <>
        <ProjectIcon project={project} />
        <span className="tb-pick-text fill">
          <span className="clip" dir="auto">
            {project.name}
          </span>
          <small className="clip">
            {project.id === current && "Current · "}
            {environment} · {project.root}
          </small>
        </span>
      </>
    ),
  }));
  if (scratch && ["no project", "without project", "none"].some((label) => label.includes(term))) {
    rows.splice(newThreadNoProjectIndex(ordered, scratch, current), 0, {
      id: scratch,
      content: (
        <>
          <MessageSquare />
          <span className="clip fill">No project</span>
          <Keys keys={shownKey("newThreadWithoutProject")} />
        </>
      ),
    });
  }
  return rows;
}
