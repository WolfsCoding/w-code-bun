import { use, useLayoutEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import {
  FolderSearch,
  CopyMinus,
  Maximize,
  Minimize,
  RotateCw,
  Search,
  Eye,
  EyeOff,
  Download,
  FilePlus2,
  FolderPlus,
  Copy,
  Clipboard,
  MessageSquarePlus,
  Pencil,
  Trash2,
  ExternalLink,
  Files,
  FileText,
  Square,
  SquareCheck,
  SquareArrowOutUpRight,
  AtSign,
  Layers,
  Ungroup,
  X,
  type Icon,
} from "@w-code/icons";
import { useWorkspace, type Workspace } from "../app/workspace";
import { DialogActions, DialogButton } from "../ui/dialogs";
import {
  group,
  groupOf,
  renameGroup,
  ungroup,
  validGroupName,
  type FileGroups,
} from "@w-code/preferences/fileGroups";
import { shownKey } from "@w-code/preferences/keys";
import { usePreferences } from "../settings/context";
import { Keys } from "../ui/Keys";
import { TextField } from "../ui/TextField";
import type { Info } from "@w-code/contracts";
import { absolute, bare, parent } from "./paths";
import { openIcon, OpenInContext } from "../app/openIn";
import { mention, type PathChange } from "./tabs";

export type ExplorerActions = {
  open: (path: string) => void;
  preview: (path: string) => void;
  mutate: (op: PathChange) => Promise<void>;
  mention: (text: string) => void;
  buffer: (path: string) => string | undefined;
  revealId: number;
};
export type Action =
  /** `files` are the ones to group. On a group, `path` is the folder it is in. */
  | {
      kind: "menu" | "Open with";
      path: string;
      files: string[];
      group?: string;
      x: number;
      y: number;
      keyboard: boolean;
    }
  | { kind: "New group"; path: string; files: string[] }
  | { kind: "Rename group"; path: string; group: string }
  | { kind: "New file" | "New folder" | "Rename" | "Delete" | "Open preview"; path: string };
type Props = {
  action: Action;
  show: (action: Action | null) => void;
  info: Info;
  actions: ExplorerActions;
  toggleHidden: () => void;
  toggleIgnored: () => void;
  /** Hides the entry or shows it again. Missing when a hidden folder decides that. */
  hide?: { hidden: boolean; toggle: () => void };
  /** Saves the groups of all projects. `name` is the one to show open. */
  setGroups: (groups: FileGroups, name?: string) => void;
  filter: () => void;
  collapse: boolean;
  toggleAll?: () => void;
  maximized: boolean;
  toggleMaximized: () => void;
  refresh: () => void;
  error: (e: unknown) => void;
};
type Item = [Icon, string, () => void, hint?: string, checked?: boolean];
async function download(ws: Workspace, path: string) {
  const { text } = await ws.call("read", path);
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  link.download = path.split("/").at(-1)!;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
export function Actions({
  action,
  show,
  info,
  actions,
  toggleHidden,
  toggleIgnored,
  hide,
  setGroups,
  filter,
  collapse,
  toggleAll,
  maximized,
  toggleMaximized,
  refresh,
  error,
}: Props) {
  const ws = useWorkspace();
  const preferences = usePreferences();
  const openIn = use(OpenInContext);
  const box = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const { kind, path } = action;
  const { fileGroups } = preferences;
  const ownGroup = "group" in action ? action.group : undefined;
  const naming = kind === "New group" || kind === "Rename group";
  const name = ownGroup === undefined ? bare(path) : "";
  const folder = !name || path.endsWith("/");
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState<string>();
  const initial = naming ? (ownGroup ?? "") : kind === "Rename" ? name : folder ? path : parent(path);
  useLayoutEffect(() => {
    const dialog = box.current!;
    dialog.showModal();
    if ("x" in action) {
      const menu = dialog.querySelector<HTMLElement>('[role="menu"]')!;
      (action.keyboard ? menu.querySelector("button")! : menu).focus();
      dialog.style.left = Math.max(6, Math.min(action.x, innerWidth - dialog.offsetWidth - 6)) + "px";
      dialog.style.top = Math.max(6, Math.min(action.y, innerHeight - dialog.offsetHeight - 6)) + "px";
    }
    const field = input.current;
    if (field) {
      const start = parent(initial).length;
      const dot = initial.lastIndexOf(".");
      field.setSelectionRange(start, !folder && dot > start ? dot : initial.length);
    }
    if (kind === "Open preview") {
      const buffer = actions.buffer(name);
      if (buffer !== undefined) setText(buffer);
      else
        void ws
          .call("read", name)
          .then((file) => setText(file.text))
          .catch((e) => setFailure(e.message));
    }
    return () => dialog.close();
  }, []);

  const items: (Item | null)[] = [];
  const opened = { ws, path: name, folder };
  const targets = (ownGroup === undefined && openIn?.targets(opened)) || [];
  const openWith = targets.map(({ id, label }): Item => [
    openIcon(id, folder),
    label,
    () => openIn?.open(opened, id),
  ]);
  if (!folder) {
    items.push([ExternalLink, "Open in new tab", () => actions.open(name)]);
    if (/\.(md|mdx|markdown|mdown|mkd)$/i.test(name))
      items.push([FileText, "Open preview", () => show({ kind: "Open preview", path })]);
    if (!info.desktop) items.push([Download, "Download", () => void download(ws, name).catch(error)]);
  }
  if (openWith.length && "x" in action) {
    const [Icon, label, run] = openWith[0];
    items.push([Icon, "Open in " + label, run]);
    if (openWith.length > 1)
      items.push([SquareArrowOutUpRight, "Open with…", () => show({ ...action, kind: "Open with" })]);
  }
  if (info.desktop && name)
    items.push([
      FolderSearch,
      info.windows ? "Reveal in File Explorer" : "Reveal in folder",
      () => void ws.call("revealEntry", name).catch(error),
    ]);
  if (items.length) items.push(null);
  items.push(
    [FilePlus2, "New file", () => show({ kind: "New file", path })],
    [FolderPlus, "New folder", () => show({ kind: "New folder", path })],
    null,
  );
  if (ownGroup !== undefined) {
    const { [ownGroup]: _, ...others } = fileGroups;
    items.push(
      [Pencil, "Rename group", () => show({ kind: "Rename group", path, group: ownGroup }), "F2"],
      [Ungroup, "Ungroup", () => setGroups(others)],
      null,
    );
  } else if (action.kind === "menu" && action.files.length) {
    const { files } = action;
    const groups = new Set(files.map((file) => groupOf(fileGroups, file)));
    const label = files.length > 1 ? `New group from ${files.length} files` : "New group";
    items.push([Layers, label, () => show({ kind: "New group", path, files })]);
    for (const target of Object.keys(fileGroups).sort())
      if (groups.size > 1 || !groups.has(target))
        items.push([
          Layers,
          "Move to group " + target,
          () => setGroups(group(fileGroups, target, files), target),
        ]);
    if (groups.size > 1 || !groups.has(undefined))
      items.push([Ungroup, "Remove from group", () => setGroups(ungroup(fileGroups, files))]);
    items.push(null);
  }
  if (hide) items.push([hide.hidden ? Eye : EyeOff, hide.hidden ? "Unhide" : "Hide", hide.toggle], null);
  const checkbox = (checked: boolean, label: string, toggle: () => void, hint?: string): Item => [
    checked ? SquareCheck : Square,
    label,
    toggle,
    hint,
    checked,
  ];
  items.push([Search, "Filter files", filter, shownKey("find")], [RotateCw, "Refresh", refresh]);
  if (toggleAll)
    items.push(
      collapse
        ? [CopyMinus, "Collapse all folders", toggleAll]
        : [Files, "Expand all folders", toggleAll],
    );
  items.push(
    [maximized ? Minimize : Maximize, maximized ? "Restore Files" : "Maximize Files", toggleMaximized],
    null,
    checkbox(preferences.showHiddenFiles, "Show hidden files", toggleHidden, shownKey("hiddenFiles")),
    checkbox(preferences.showIgnoredFiles, "Show git-ignored files", toggleIgnored),
  );
  if (name) {
    const copy = (value: string) => void navigator.clipboard.writeText(value).catch(error);
    items.push(
      null,
      ...(info.copyFiles && !folder
        ? [[Files, "Copy file", () => void ws.call("copyFile", name).catch(error)] as Item]
        : []),
      [Copy, "Copy path", () => copy(absolute(ws.root, name))],
      [Clipboard, "Copy relative path", () => copy(name)],
      [AtSign, "Copy mention", () => copy(mention(name))],
      [MessageSquarePlus, "Add to chat", () => actions.mention(mention(name))],
      null,
      [Pencil, "Rename", () => show({ kind: "Rename", path }), "F2"],
      [Trash2, "Delete", () => show({ kind: "Delete", path }), "Del"],
    );
  }

  async function submit() {
    if (busy) return;
    setBusy(true);
    try {
      const value = input.current?.value ?? "";
      if (action.kind === "New group" || action.kind === "Rename group") {
        const to = value.trim();
        if (!validGroupName(to)) throw Error("Use up to 60 characters without a slash.");
        const groups =
          action.kind === "New group"
            ? group(fileGroups, to, action.files)
            : renameGroup(fileGroups, action.group, to);
        setGroups(groups, to);
        return show(null);
      }
      if (kind === "New file") {
        await ws.call("changeEntry", { kind: "create", path: value });
        actions.open(value);
      } else if (kind === "New folder") {
        await ws.call("changeEntry", { kind: "mkdir", path: value });
      } else if (kind === "Rename") {
        if (name !== value)
          await actions.mutate({ kind: "rename", path: name, to: value, directory: folder });
      } else if (kind === "Delete") {
        await actions.mutate({ kind: "delete", path: name, directory: folder });
      }
    } catch (e) {
      error(e);
    }
    // A failed delete can still have removed part of a folder.
    refresh();
    show(null);
  }

  const menu = "x" in action;
  return (
    <dialog
      ref={box}
      aria-label={kind === "menu" ? "File actions" : kind}
      className={
        menu
          ? "popup explorer-menu"
          : "wc-modal " + (kind === "Open preview" ? "explorer-markdown" : "wc-confirm explorer-form")
      }
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) show(null);
      }}
      onMouseDown={(e) => {
        if (e.target === box.current && !busy) show(null);
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {menu ? (
        <div
          role="menu"
          tabIndex={-1}
          onKeyDown={(e) => {
            const buttons = Array.from(e.currentTarget.querySelectorAll("button"));
            const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
            const next = (
              {
                ArrowDown: index + 1,
                ArrowUp: index < 0 ? buttons.length - 1 : index - 1,
                Home: 0,
                End: buttons.length - 1,
              } as Record<string, number>
            )[e.key];
            if (next !== undefined) {
              e.preventDefault();
              buttons[(next + buttons.length) % buttons.length].focus();
            }
          }}
        >
          {(kind === "Open with" ? openWith : items).map((item, i) => {
            if (!item) return <div key={i} className="rule" />;
            const [Icon, label, run, hint, checked] = item;
            return (
              <button
                key={label}
                role={checked === undefined ? "menuitem" : "menuitemcheckbox"}
                aria-checked={checked}
                className="item"
                onPointerMove={(e) => {
                  if (e.pointerType !== "touch") e.currentTarget.focus({ preventScroll: true });
                }}
                onClick={() => {
                  show(null);
                  run();
                }}
              >
                <Icon />
                {label}
                <span className="fill" />
                {hint && <Keys keys={hint} />}
              </button>
            );
          })}
        </div>
      ) : kind === "Open preview" ? (
        <div>
          <div className="row">
            <strong className="fill clip">{name}</strong>
            <button data-tip aria-label="Close preview" onClick={() => show(null)}>
              <X />
            </button>
          </div>
          <article className="answer">
            {failure ||
              (text === undefined ? (
                "Loading…"
              ) : (
                <Markdown
                  components={{
                    img: ({ alt }) => <span>{alt}</span>,
                    a: ({ children }) => <span>{children}</span>,
                  }}
                >
                  {text}
                </Markdown>
              ))}
          </article>
        </div>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <div className="wc-confirm-copy">
            <h2>{kind === "Delete" ? "Delete " + (folder ? "folder" : "file") + "?" : kind}</h2>
            {kind === "Delete" ? (
              <p>
                This will permanently delete <b>{name}</b>
                {folder && " and everything in it, including hidden files"}.
              </p>
            ) : (
              <label>
                {naming ? "Group name, shown in every project" : "Path relative to " + ws.name}
                <TextField
                  ref={input}
                  aria-label={naming ? "Group name" : "Workspace path"}
                  defaultValue={initial}
                  spellCheck={false}
                  required
                  disabled={busy}
                />
              </label>
            )}
          </div>
          <DialogActions>
            <DialogButton disabled={busy} onClick={() => show(null)}>
              Cancel
            </DialogButton>
            <DialogButton
              type="submit"
              variant={kind === "Delete" ? "danger" : "primary"}
              disabled={busy}
            >
              {kind.startsWith("New") ? "Create" : kind === "Rename group" ? "Rename" : kind}
            </DialogButton>
          </DialogActions>
        </form>
      )}
    </dialog>
  );
}
