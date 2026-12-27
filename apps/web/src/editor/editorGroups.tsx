import { Fragment, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowRightToLine,
  Clipboard,
  CodeXml,
  Columns2,
  Combine,
  Copy,
  Ellipsis,
  Eye,
  FileCheck,
  ListX,
  PanelRight,
  Pin,
  PinOff,
  Save,
  SquareX,
  WrapText,
  X,
} from "@w-code/icons";
import { Editor, FindSession, type EditorProps, type FindOptions } from "@w-code/editor";
import { groupsOf, type GroupAction, type EditorGroup } from "@w-code/editor/groups";
import { commandOf, shownKey } from "@w-code/preferences/keys";
import type { Thread, State, Repo } from "@w-code/contracts";
import { absolute } from "../explorer/paths";
import { FileIcon } from "../panels";
import { FilePreview } from "../previews/FilePreview";
import { TextFile } from "../previews/TextFile";
import { hasSource, previewOf, showsPreview } from "../previews/kinds";
import { OpenInButton, placeIn } from "../app/openIn";
import { nameOf, positionLabel } from "../app/state";
import { ActionMenu, type MenuItem } from "../ui/popover";
import { Keys } from "../ui/Keys";
import { useWorkspace } from "../app/workspace";
import "./editorGroups.css";

type Props = {
  covered: boolean;
  /** Automatic panels hide the editor without remounting it and taking focus on return. */
  behindPanel?: boolean;
  thread: Thread;
  /** The root the thread works in. Its files are separate from every other root's. */
  workspace: string;
  /** Changes when files in the workspace may have. */
  revision: number;
  state: State;
  onFindOptionChange: (key: keyof FindOptions, enabled: boolean) => void;
  onGoToLine: EditorProps["onGoToLine"];
  repo: Repo;
  buffers: Record<string, { text: string; saved: string }>;
  errors: Record<string, string>;
  dispatch: (action: GroupAction) => void;
  edit: (text: string, path: string) => void;
  /** Shows a place in a file of the workspace, such as a definition. */
  openAt: (path: string, line?: number, column?: number, length?: number) => void;
  /** Changes files other than the one in the editor, for a rename. */
  editFiles: NonNullable<EditorProps["onEdits"]>;
  save: () => void;
  close: (paths: string[], group: string) => void;
  report: (error: unknown) => void;
  cursor: (text: string) => void;
  togglePanel: () => void;
  children: ReactNode;
  review?: ReactNode;
};

type GroupProps = Props & { group: EditorGroup; focused: boolean };

function Group(props: GroupProps) {
  // The keyed group outlives both cold file loads and a temporary GitHub page.
  // W Code opens that page as a tab in just the focused group. Its siblings
  // resume the same model, including their local options and selection scope.
  const [findSession] = useState(() => new FindSession());
  const { covered, focused } = props;
  useLayoutEffect(() => {
    if (covered) findSession.paused = !focused;
  }, [covered, focused, findSession]);
  if (covered) return null;
  return <GroupView {...props} findSession={findSession} />;
}

function GroupView({
  behindPanel,
  findSession,
  group,
  focused,
  thread,
  workspace,
  revision,
  state,
  onFindOptionChange,
  onGoToLine,
  buffers,
  errors,
  repo,
  dispatch,
  edit,
  openAt,
  editFiles,
  save,
  close,
  report,
  cursor,
  togglePanel,
  children,
  review,
}: GroupProps & { findSession: FindSession }) {
  const ws = useWorkspace();
  const { id, active, tabs, pinned } = group;
  const input = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  const [wrapOverride, setWrapOverride] = useState<boolean>();
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => setNarrow(entry.contentRect.width < 600));
    observer.observe(input.current!);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => setWrapOverride(undefined), [state.wordWrap]);
  const wrapped = wrapOverride ?? (state.wordWrap || narrow);
  const strip = useRef<HTMLDivElement>(null);
  const wasFocused = useRef(focused);
  const [more, showMore] = useState(false);
  const [tabMenu, setTabMenu] = useState<{ path: string; anchor: { x: number; y: number } }>();
  // A file can take a while to load. Whoever moved on to another field by then keeps typing there.
  const openedFrom = useMemo(() => document.activeElement, [thread.id, active]);
  const takesFocus = () => {
    if (behindPanel) return false;
    const now = document.activeElement;
    return now === openedFrom || !now?.matches("input, textarea, [contenteditable]");
  };
  const file = Object.hasOwn(buffers, active) ? buffers[active] : undefined;
  const failed = Object.hasOwn(errors, active) ? errors[active] : undefined;
  const preview = !!active && showsPreview(active, group);
  const switches = !!previewOf(active) && hasSource(active);
  const togglePreview = () => dispatch({ type: "render", id, path: active, on: !preview });
  const dirty = (path: string) => buffers[path]?.text !== buffers[path]?.saved;
  const split = () => dispatch({ type: "split", id, newId: crypto.randomUUID() });
  const focus = () => {
    if (!focused) dispatch({ type: "focus", id });
  };
  function open(path: string) {
    dispatch({ type: "open", id, path });
    if (path === active) input.current?.querySelector("textarea")?.focus({ preventScroll: true });
  }
  useLayoutEffect(() => {
    // When closing a split removes the focused node, hand keyboard input to the survivor.
    if (focused && !wasFocused.current && document.activeElement === document.body)
      input.current?.querySelector("textarea")?.focus({ preventScroll: true });
    wasFocused.current = focused;
  }, [focused]);
  useLayoutEffect(() => {
    strip.current?.querySelector(".tab.active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active, pinned]);
  useLayoutEffect(() => {
    if (!more) return;
    const dismiss = () => showMore(false);
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        dismiss();
        input.current?.querySelector("textarea")?.focus();
      }
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", escape);
    };
  }, [more]);
  function tabItems(path: string): MenuItem[] {
    const copy = (text: string) => void navigator.clipboard.writeText(text).catch(report);
    // Pinned tabs only close one by one.
    const closing = (label: string, icon: ReactNode, among: string[]): MenuItem => {
      const paths = among.filter((tab) => !pinned.includes(tab));
      return { label, icon, action: () => close(paths, id), disabled: !paths.length };
    };
    const others = tabs.filter((tab) => tab !== path);
    const saved = tabs.filter((tab) => !dirty(tab));
    return [
      {
        label: "Close",
        icon: <X />,
        action: () => close([path], id),
        hint: <Keys keys={shownKey("closeEditor")} />,
      },
      closing("Close others", <ListX />, others),
      closing("Close to the right", <ArrowRightToLine />, tabs.slice(tabs.indexOf(path) + 1)),
      closing("Close saved", <FileCheck />, saved),
      closing("Close all", <SquareX />, tabs),
      {
        label: pinned.includes(path) ? "Unpin tab" : "Pin tab",
        icon: pinned.includes(path) ? <PinOff /> : <Pin />,
        action: () => dispatch({ type: "pin", id, path }),
        separatorBefore: true,
      },
      {
        label: "Split right",
        icon: <Columns2 />,
        action: () => {
          dispatch({ type: "open", id, path });
          split();
        },
      },
      {
        label: "Copy path",
        icon: <Copy />,
        action: () => copy(absolute(workspace, path)),
        separatorBefore: true,
      },
      { label: "Copy relative path", icon: <Clipboard />, action: () => copy(path) },
    ];
  }
  return (
    <section
      className="we-group"
      style={{ flexGrow: group.size ?? 1 }}
      aria-label="Editor group"
      data-focused={focused}
      onFocusCapture={focus}
      onPointerDownCapture={focus}
    >
      <nav className="row tabs" aria-label="Open files">
        <div
          className="row tab-strip fill"
          ref={strip}
          onWheel={(e) => {
            if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY;
          }}
        >
          {tabs.map((path) => {
            const pin = pinned.includes(path);
            const status = repo.changes.find((change) => change.path === path)?.status;
            const name = nameOf(path);
            return (
              <div
                key={path}
                className={"tab row " + (path === active ? "active" : "")}
                data-pinned={pin}
                data-preview={(thread.preview === path && !dirty(path) && !pin) || undefined}
                onMouseDown={(e) => {
                  if (e.button === 1) {
                    e.preventDefault();
                    close([path], id);
                  }
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  const box = e.currentTarget.getBoundingClientRect();
                  setTabMenu({ path, anchor: { x: box.left, y: box.bottom } });
                }}
              >
                <button
                  onClick={() => open(path)}
                  data-tip={path}
                  aria-current={path === active ? "page" : undefined}
                >
                  <FileIcon path={path} />
                  <span className="clip">{name}</span>
                  {status && <span className="we-git">{status === "??" ? "U" : status}</span>}
                </button>
                <button
                  data-tip
                  aria-label={(pin ? "Unpin " : "Close ") + name}
                  onClick={() => (pin ? dispatch({ type: "pin", id, path }) : close([path], id))}
                >
                  {pin ? <Pin /> : dirty(path) ? <i className="dot" /> : <X />}
                  {pin && dirty(path) && <i className="dot" />}
                </button>
              </div>
            );
          })}
        </div>
        {file && dirty(active) && (
          <button data-tip aria-label="Save" onClick={save}>
            <Save />
          </button>
        )}
        {switches && (
          <button data-tip aria-label={preview ? "Show Source" : "Show Preview"} onClick={togglePreview}>
            {preview ? <CodeXml /> : <Eye />}
          </button>
        )}
        {active && (
          <OpenInButton
            opened={() => ({
              ws,
              path: active,
              place: file && !preview ? placeIn(file.text, group.views[active]) : undefined,
            })}
          />
        )}
        {file && !preview && (
          <button
            data-tip
            aria-label="Wrap lines in this editor"
            aria-pressed={wrapped}
            className="we-wrap-toggle"
            onClick={() => setWrapOverride(!wrapped)}
          >
            <WrapText /> Wrap
          </button>
        )}
        {(file || preview) && (
          <button data-tip aria-label="Split Editor Right" onClick={split}>
            <Columns2 />
            <span className="we-action-name">Split</span>
          </button>
        )}
        <button
          data-tip
          aria-label="More Editor Actions"
          onPointerDown={(e) => e.stopPropagation()}
          aria-expanded={more}
          onClick={() => showMore(!more)}
        >
          <Ellipsis />
          <span className="we-action-name">More</span>
        </button>
      </nav>
      {tabMenu && (
        <ActionMenu
          anchor={tabMenu.anchor}
          label={"Actions for " + nameOf(tabMenu.path)}
          items={tabItems(tabMenu.path)}
          onClose={() => setTabMenu(undefined)}
        />
      )}
      {more && (
        <div
          className="we-actions"
          role="group"
          aria-label="Editor actions"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => showMore(false)}
        >
          {active && (
            <>
              <button autoFocus onClick={() => dispatch({ type: "pin", id, path: active })}>
                {pinned.includes(active) ? <PinOff /> : <Pin />}
                {pinned.includes(active) ? "Unpin tab" : "Pin tab"}
              </button>
              <button onClick={() => close([active], id)}>
                <X />
                Close {nameOf(active)}
              </button>
            </>
          )}
          {switches && !preview && (
            <button
              onClick={() => {
                const side = crypto.randomUUID();
                dispatch({ type: "split", id, newId: side });
                dispatch({ type: "render", id: side, path: active, on: true });
              }}
            >
              <Eye />
              Open Preview to the Side
            </button>
          )}
          {(file || preview) && (
            <button onClick={split}>
              <Columns2 />
              Split Editor Right
            </button>
          )}
          {(thread.editorGroups?.length ?? 0) > 1 && (
            <button onClick={() => dispatch({ type: "join", id })}>
              <Combine />
              Join All Editor Groups
            </button>
          )}
          <button onClick={togglePanel}>
            <PanelRight />
            Toggle side panel
          </button>
        </div>
      )}
      <div className="fill editor-space" ref={input}>
        {focused && review}
        {preview ? (
          <FilePreview
            key={active}
            path={active}
            {...{ workspace, revision }}
            text={file?.text}
            dirty={!!file && dirty(active)}
            open={(path, line) => {
              openAt(path, line);
              // Following links from page to page stays in the preview.
              if (!line && previewOf(path) === "markdown") dispatch({ type: "render", path, on: true });
            }}
            activate={focus}
          />
        ) : file ? (
          <Editor
            path={active}
            workspace={workspace}
            value={file.text}
            active={focused}
            takesFocus={takesFocus}
            viewId={thread.id + "/" + id}
            findSession={findSession}
            findOptions={state.findOptions}
            onFindOptionChange={onFindOptionChange}
            onGoToLine={onGoToLine}
            initialView={Object.hasOwn(group.views, active) ? group.views[active] : undefined}
            onViewChange={(view) => dispatch({ type: "view", view, id, path: active })}
            onChange={(text) => edit(text, active)}
            onOpen={openAt}
            onEdits={editFiles}
            onSave={save}
            onCursor={(line, col, selected) => cursor(positionLabel(line, col, selected))}
            theme={state.theme}
            fontSize={state.fontSize}
            wordWrap={wrapped}
          />
        ) : failed && /^(File too large|Binary file)/.test(failed) ? (
          <TextFile
            key={active}
            path={active}
            {...{ workspace, revision }}
            active={focused}
            theme={state.theme}
            fontSize={state.fontSize}
          />
        ) : active ? (
          <div className="welcome">
            {failed || "Opening file…"}
            {failed && <button onClick={() => close([active], id)}>Close tab</button>}
          </div>
        ) : (
          children
        )}
      </div>
    </section>
  );
}

export function EditorGroups(props: Props) {
  const { thread, dispatch, close } = props;
  const groups = groupsOf(thread);
  const selected = groups.find((g) => g.id === thread.activeGroup) ?? groups[0];
  return (
    <section
      className="pane editor-pane fill"
      style={props.covered || props.behindPanel ? { display: "none" } : undefined}
      onKeyDown={(e) => {
        if (props.covered) return;
        const command = commandOf(e);
        const { id, tabs, active } = selected;
        const index = Number(/^group([1-9])$/.exec(command ?? "")?.[1]) - 1;
        const step = command === "nextEditor" ? 1 : command === "previousEditor" ? -1 : 0;
        if (command === "splitEditor" && active)
          dispatch({ type: "split", id, newId: crypto.randomUUID() });
        else if (step && tabs.length)
          dispatch({
            type: "open",
            id,
            path: tabs[(tabs.indexOf(active) + step + tabs.length) % tabs.length],
          });
        else if (command === "closeEditor" && active) close([active], id);
        else if (groups[index]) {
          dispatch({ type: "focus", id: groups[index].id });
          e.currentTarget.querySelectorAll("textarea")[index]?.focus({ preventScroll: true });
        } else return;
        e.preventDefault();
      }}
    >
      {groups.map((group, i) => (
        <Fragment key={thread.id + "/" + group.id}>
          {!props.covered && i > 0 && (
            <div
              className="divider"
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize editor groups"
              tabIndex={0}
              aria-valuenow={Math.round(
                (100 * (groups[i - 1].size ?? 1)) / ((groups[i - 1].size ?? 1) + (group.size ?? 1)),
              )}
              onKeyDown={(e) => {
                if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
                e.preventDefault();
                const current = groups[i - 1].size ?? 1;
                const total = current + (group.size ?? 1);
                const left =
                  Math.max(
                    0.15,
                    Math.min(0.85, current / total + (e.key === "ArrowLeft" ? -0.05 : 0.05)),
                  ) * total;
                dispatch({ type: "resize", id: groups[i - 1].id, left, right: total - left });
              }}
              onDoubleClick={() => dispatch({ type: "resize", id: groups[i - 1].id, left: 1, right: 1 })}
              onPointerDown={(e) => {
                const el = e.currentTarget;
                const previous = el.previousElementSibling!.getBoundingClientRect();
                const width = previous.width + el.nextElementSibling!.getBoundingClientRect().width;
                const total = (groups[i - 1].size ?? 1) + (group.size ?? 1);
                el.setPointerCapture(e.pointerId);
                el.onpointermove = (event) => {
                  const left =
                    Math.max(0.15, Math.min(0.85, (event.clientX - previous.left) / width)) * total;
                  dispatch({ type: "resize", id: groups[i - 1].id, left, right: total - left });
                };
                el.onlostpointercapture = () => {
                  el.onpointermove = null;
                };
              }}
            />
          )}
          <Group
            key={group.tabs.length ? "files" : "empty"}
            {...props}
            group={group}
            focused={group.id === selected.id}
          />
        </Fragment>
      ))}
    </section>
  );
}
