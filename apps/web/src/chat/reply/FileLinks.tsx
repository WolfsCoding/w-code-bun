import { createContext, use, useMemo, useState, type ReactNode } from "react";
import { Clipboard, Copy, FileDiff, Files, FileText } from "@w-code/icons";
import { useWorkspace, type Workspace } from "../../app/workspace";
import { usePreferences } from "../../settings/context";
import { ActionMenu, type MenuItem } from "../../ui/popover";
import { LinkedFile, viewable } from "./LinkedFile";
import type { FileLink } from "./paths";
import { takeOut } from "./takeOut";

export type FileActions = {
  open: (path: string, line?: number) => void;
  /** Shows how the thread last changed a file of the project. Undefined when it did not. */
  openChange?: (path: string) => (() => void) | undefined;
  /** Whether this is the window of the app, which shows files in folders and downloads none. */
  desktop?: boolean;
  /** Whether the host can put a file on the clipboard of this computer. */
  copyFiles?: boolean;
  /** Whether this is a device the host sends no files to. */
  paired?: boolean;
  report?: (error: unknown) => void;
};

/** A click opens a file, and a right click its menu. */
type Links = { open: (file: FileLink) => void; menu: (file: FileLink, at: Place) => void };
type Place = HTMLElement | { x: number; y: number };
export const FileLinksContext = createContext<Links>({ open: () => {}, menu: () => {} });

/** The full path of a file. For one outside the project the host knows it, unless it is gone. */
const fullPath = async ({ named, path }: FileLink, ws: Workspace) => {
  if (path === undefined)
    return ws.call("replyFile", named).then(
      ({ file }) => file,
      () => named,
    );
  const windows = ws.root.includes("\\");
  return ws.root.replace(/[\\/]$/, "") + (windows ? "\\" + path.replaceAll("/", "\\") : "/" + path);
};

/** Holds the menu and the viewer of the files a reply links to. */
export function FileLinks({ actions, children }: { actions: FileActions; children: ReactNode }) {
  const ws = useWorkspace();
  const [menu, setMenu] = useState<{ file: FileLink; at: Place }>();
  const [viewed, setViewed] = useState<FileLink>();
  const { fileLinks } = usePreferences();
  const links = useMemo<Links>(
    () => ({
      open(file) {
        const inDialog = fileLinks === "dialog" && !actions.paired && viewable(file.named);
        if (file.path === undefined || inDialog) setViewed(file);
        else actions.open(file.path, file.line);
      },
      menu: (file, at) => setMenu({ file, at }),
    }),
    [actions, fileLinks],
  );
  const { desktop, copyFiles, openChange, report = () => {} } = actions;
  function itemsOf(file: FileLink): MenuItem[] {
    const { named, path } = file;
    const change = path === undefined ? undefined : openChange?.(path);
    const copy = async (text: string | Promise<string>) =>
      navigator.clipboard.writeText(await text).catch(report);
    const { label, icon, run } = takeOut(ws, named, desktop);
    const items: MenuItem[] = [{ label: "Open", action: () => links.open(file), icon: <FileText /> }];
    if (change) items.push({ label: "Open diff", action: change, icon: <FileDiff /> });
    items.push(
      { label, icon, action: () => void run().catch(report) },
      ...(copyFiles
        ? [
            {
              label: "Copy file",
              icon: <Files />,
              action: () => void ws.call("copyFile", named).catch(report),
              separatorBefore: true,
            },
          ]
        : []),
      {
        label: "Copy path",
        action: () => void copy(fullPath(file, ws)),
        icon: <Copy />,
        separatorBefore: !copyFiles,
      },
    );
    if (path !== undefined)
      items.push({ label: "Copy relative path", action: () => void copy(path), icon: <Clipboard /> });
    return items;
  }
  return (
    <>
      <FileLinksContext value={links}>{children}</FileLinksContext>
      {menu && (
        <ActionMenu
          anchor={menu.at}
          label="File actions"
          items={itemsOf(menu.file)}
          onClose={() => setMenu(undefined)}
        />
      )}
      {viewed && (
        <LinkedFile
          file={viewed}
          desktop={desktop}
          edit={
            viewed.path === undefined
              ? undefined
              : () => {
                  setViewed(undefined);
                  actions.open(viewed.path!, viewed.line);
                }
          }
          close={() => setViewed(undefined)}
        />
      )}
    </>
  );
}

export function FileButton({ file, children }: { file: FileLink; children: ReactNode }) {
  const { open, menu } = use(FileLinksContext);
  return (
    <button
      className="chat-link"
      data-tip={"Open " + file.named}
      onClick={() => open(file)}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        // The keyboard opens a menu without a place.
        const { clientX: x, clientY: y } = e;
        menu(file, x || y ? { x, y } : e.currentTarget);
      }}
    >
      {children}
    </button>
  );
}
