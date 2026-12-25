import { Download, FolderSearch } from "@w-code/icons";
import { nameOf } from "../../app/state";
import type { Workspace } from "../../app/workspace";

async function download(ws: Workspace, named: string) {
  const { url, file } = await ws.call("replyFile", named);
  const response = await fetch(url);
  if (!response.ok) throw Error("This file could not be read.");
  const link = document.createElement("a");
  link.href = URL.createObjectURL(await response.blob());
  link.download = nameOf(file.replaceAll("\\", "/"));
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

/**
 * How a file a reply names gets to other apps. The desktop web view has no download handling, and
 * only the desktop can show a file in its folder.
 */
export const takeOut = (ws: Workspace, named: string, desktop?: boolean) =>
  desktop
    ? {
        label: ws.root.includes("\\") ? "Reveal in File Explorer" : "Reveal in folder",
        icon: <FolderSearch />,
        run: async () => void (await ws.call("revealReplyFile", named)),
      }
    : { label: "Download", icon: <Download />, run: () => download(ws, named) };
