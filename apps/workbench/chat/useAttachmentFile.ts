import { useEffect, useState } from "react";
import type { Attachment, PreviewFile } from "../../../packages/protocol";
import { call } from "../app/api";
import { useWorkspace } from "../app/workspace";

const files = new Map<string, Promise<PreviewFile>>();
function fileAt(path: string) {
  let file = files.get(path);
  if (!file) {
    file = call("attachmentFile", path);
    files.set(path, file);
    file.catch(() => files.delete(path));
  }
  return file;
}

export type LoadedFile = { file?: PreviewFile; error?: string };
/** Where the page loads an attachment's copy from. A paired device gets pictures as data. */
export function useAttachmentFile({ file: path, image, size = 0 }: Attachment): LoadedFile {
  const ws = useWorkspace();
  const [loaded, set] = useState<LoadedFile & { path: string }>();
  useEffect(() => {
    if (!path) return;
    let live = true;
    fileAt(path)
      .catch(async (error) => {
        if (!image) throw error;
        return { url: await ws.call("replyImage", path), size };
      })
      .then(
        (file) => live && set({ path, file }),
        (error) => live && set({ path, error: error.message }),
      );
    return () => {
      live = false;
    };
  }, [path, ws]);
  if (!path) return image ? { file: { url: image, size } } : {};
  return loaded?.path === path ? loaded : {};
}
