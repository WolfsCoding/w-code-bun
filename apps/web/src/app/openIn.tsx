// Follows T3 Code's OpenInPicker.tsx and fileContextMenu.ts.
import { createContext, use, useEffect, useMemo, useState } from "react";
import { AppWindow, CodeXml, FolderOpen, SquareArrowOutUpRight } from "@w-code/icons";
import { runsWhenOpened, type OpenTarget, type Place } from "@w-code/contracts/open";
import { head, normalize, type ViewState } from "@w-code/editor/model";
import type { Preferences } from "@w-code/preferences";
import { shownKey } from "@w-code/preferences/keys";
import { ActionMenu, type MenuItem } from "../ui/popover";
import { shortcutText } from "../ui/shortcut";
import { call } from "./api";
import type { Workspace } from "./workspace";

/** A file, a folder or, with an empty path, the whole workspace. */
export type Opened = { ws: Workspace; path: string; folder?: boolean; place?: Place };
type OpenIn = {
  /** Every app for it, the preferred editor first. */
  targets: (opened: Opened) => OpenTarget[];
  /** Opens it, in the preferred app unless another is named. `keep` makes that one the preferred. */
  open: (opened: Opened, target?: string, keep?: boolean) => void;
  /** Looks for editors that were installed or removed since. */
  refresh: () => void;
};
/** Absent where the host cannot open other apps, as in a browser on another computer. */
export const OpenInContext = createContext<OpenIn | undefined>(undefined);

export function useOpenIn(
  desktop: boolean,
  preferred: string,
  write: (scope: "device", patch: Pick<Preferences, "openIn">) => unknown,
  report: (error: unknown) => void,
) {
  const [editors, setEditors] = useState<OpenTarget[]>([]);
  const [asked, refresh] = useState(0);
  useEffect(() => {
    let alive = true;
    // Without the list the system's own app is still there.
    if (desktop) call("openTargets").then((found) => alive && setEditors(found), console.error);
    return () => {
      alive = false;
    };
  }, [desktop, asked]);
  return useMemo((): OpenIn | undefined => {
    if (!desktop) return;
    const targets = ({ ws, path, folder }: Opened) => {
      const manager = ws.root.includes("\\") ? "File Explorer" : "File manager";
      const system = folder || !path ? manager : runsWhenOpened(path) ? undefined : "Default app";
      return [
        ...editors.filter(({ id }) => id === preferred),
        ...editors.filter(({ id }) => id !== preferred),
        ...(system ? [{ id: "default", label: system }] : []),
      ];
    };
    return {
      targets,
      refresh: () => refresh((n) => n + 1),
      open(opened, target = targets(opened)[0]?.id, keep = false) {
        if (!target) return report("No installed editors found");
        if (keep && target !== "default" && target !== preferred) write("device", { openIn: target });
        opened.ws.call("openIn", opened.path, target, opened.place).catch(report);
      },
    };
  }, [desktop, editors, preferred]);
}

const icons = { default: AppWindow, folder: FolderOpen, editor: CodeXml };
export const openIcon = (id: string, folder: boolean) =>
  icons[id !== "default" ? "editor" : folder ? "folder" : "default"];

/** Where the cursor is in a file's text, for the app that opens the file. */
export function placeIn(text: string, view?: ViewState): Place | undefined {
  if (!view) return;
  const lines = normalize(text).slice(0, head(view)).split("\n");
  return { line: lines.length, column: lines.at(-1)!.length + 1 };
}

/** The apps for a file or a project. `opened` is read again when one is picked. */
export function openItems(openIn: OpenIn, opened: () => Opened): MenuItem[] {
  const { path, folder } = opened();
  const items = openIn.targets(opened()).map(({ id, label }, i): MenuItem => {
    const Icon = openIcon(id, folder || !path);
    return {
      label,
      icon: <Icon />,
      hint: i ? undefined : shortcutText(shownKey("openIn")),
      separatorBefore: id === "default",
      action: () => openIn.open(opened(), id, true),
    };
  });
  return items.length ? items : [{ label: "No installed editors found", disabled: true }];
}

export function OpenInButton({ opened }: { opened: () => Opened }) {
  const openIn = use(OpenInContext);
  const [menu, show] = useState<{ anchor: HTMLElement; keyboard: boolean }>();
  if (!openIn) return null;
  const { path } = opened();
  return (
    <>
      <button
        data-tip
        aria-label={path ? "Open file in…" : "Open project in…"}
        aria-haspopup="menu"
        aria-expanded={!!menu}
        onClick={(e) => {
          if (!menu) openIn.refresh();
          show(menu ? undefined : { anchor: e.currentTarget, keyboard: e.detail === 0 });
        }}
      >
        <SquareArrowOutUpRight />
      </button>
      {menu && (
        <ActionMenu
          {...menu}
          label="Open in"
          align="end"
          onClose={() => show(undefined)}
          items={openItems(openIn, opened)}
        />
      )}
    </>
  );
}
