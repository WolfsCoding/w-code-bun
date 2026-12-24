import { use, useLayoutEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import {
  FolderSearch,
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
  FileText,
  SquareArrowOutUpRight,
  AtSign,
  X,
  type LucideIcon,
} from "lucide-react";
import { useWorkspace, type Workspace } from "../app/workspace";
import { shownKey } from "../../../packages/preferences/keys";
import { usePreferences } from "../settings/context";
import { shortcutText } from "../ui/shortcut";
import type { Info } from "../../../packages/protocol";
import { bare, parent } from "./useExplorerTree";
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
  | { kind: "menu" | "Open with"; path: string; x: number; y: number }
  | { kind: "New file" | "New folder" | "Rename" | "Delete" | "Open preview"; path: string };
type Props = {
  action: Action;
  show: (action: Action | null) => void;
  info: Info;
  actions: ExplorerActions;
  toggleHidden: () => void;
  refresh: () => void;
  error: (e: unknown) => void;
};
type Item = [LucideIcon, string, () => void, string?];
async function download(ws: Workspace, path: string) {
  const { text } = await ws.call("read", path);
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  link.download = path.split("/").at(-1)!;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
export function Actions({ action, show, info, actions, toggleHidden, refresh, error }: Props) {
  const ws = useWorkspace();
  const preferences = usePreferences();
  const openIn = use(OpenInContext);
  const box = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const { kind, path } = action;
  const name = bare(path);
  const folder = !name || path.endsWith("/");
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState<string>();
  const initial = kind === "Rename" ? name : folder ? path : parent(path);
  useLayoutEffect(() => {
    const dialog = box.current!;
    dialog.showModal();
    if ("x" in action) {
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
  const targets = openIn?.targets(opened) ?? [];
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
    [
      preferences.showHiddenFiles ? EyeOff : Eye,
      preferences.showHiddenFiles ? "Hide hidden files" : "Show hidden files",
      toggleHidden,
      shortcutText(shownKey("hiddenFiles")),
    ],
  );
  if (name) {
    const copy = (value: string) => void navigator.clipboard.writeText(value).catch(error);
    const absolute =
      ws.root.replace(/[\\/]$/, "") +
      (ws.root.includes("\\") ? "\\" + name.replaceAll("/", "\\") : "/" + name);
    items.push(
      null,
      [Copy, "Copy path", () => copy(absolute)],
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
    setFailure("");
    try {
      const value = input.current?.value ?? "";
      if (kind === "New file") {
        await ws.call("save", value, "", null);
        actions.open(value);
      } else if (kind === "New folder") {
        await ws.call("changeEntry", { kind: "mkdir", path: value });
      } else if (kind === "Rename") {
        if (name !== value)
          await actions.mutate({ kind: "rename", path: name, to: value, directory: folder });
      } else if (kind === "Delete") {
        await actions.mutate({ kind: "delete", path: name, directory: folder });
      }
      refresh();
      show(null);
    } catch (e) {
      setBusy(false);
      setFailure(e instanceof Error ? e.message : String(e));
    }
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
          onKeyDown={(e) => {
            const buttons = Array.from(e.currentTarget.querySelectorAll("button"));
            const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
            const next = (
              { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: buttons.length - 1 } as Record<
                string,
                number
              >
            )[e.key];
            if (next !== undefined) {
              e.preventDefault();
              buttons[(next + buttons.length) % buttons.length].focus();
            }
          }}
        >
          {(kind === "Open with" ? openWith : items).map((item, i) => {
            if (!item) return <div key={i} className="rule" />;
            const [Icon, label, run, hint] = item;
            return (
              <button
                key={label}
                role="menuitem"
                className="item"
                onClick={() => {
                  show(null);
                  run();
                }}
              >
                <Icon />
                {label}
                <span className="fill" />
                {hint && <kbd>{hint}</kbd>}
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
                This will permanently delete <b>{name}</b>.{" "}
                {folder && "Only empty folders can be deleted."}
              </p>
            ) : (
              <label>
                Path relative to {ws.name}
                <input
                  ref={input}
                  aria-label="Workspace path"
                  defaultValue={initial}
                  spellCheck={false}
                  required
                  disabled={busy}
                />
              </label>
            )}
            {failure && <p role="alert">{failure}</p>}
          </div>
          <div className="wc-confirm-actions">
            <button type="button" disabled={busy} onClick={() => show(null)}>
              Cancel
            </button>
            <button
              type="submit"
              className={kind === "Delete" ? "wc-danger" : "wc-primary"}
              disabled={busy}
            >
              {kind.startsWith("New") ? "Create" : kind}
            </button>
          </div>
        </form>
      )}
    </dialog>
  );
}
