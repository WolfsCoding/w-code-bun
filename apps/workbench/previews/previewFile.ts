import { useEffect, useState } from "react";
import type { PreviewFile } from "../../../packages/protocol";
import { callIn } from "../app/api";

export const sizeOf = (bytes: number) =>
  bytes < 1024
    ? bytes + " B"
    : bytes < 1024 * 1024
      ? Math.round(bytes / 1024) + " KB"
      : (bytes / 1024 / 1024).toFixed(1) + " MB";

/** Where a preview reads a file. The address changes when the file does. */
export function usePreviewFile(workspace: string, path: string, revision: number) {
  const [file, setFile] = useState<PreviewFile>();
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    callIn(workspace, "previewFile", path).then(
      (next) => {
        if (!alive) return;
        setError("");
        setFile((old) => (old?.url === next.url ? old : next));
      },
      (error) => alive && setError(error.message),
    );
    return () => {
      alive = false;
    };
  }, [workspace, path, revision]);
  return { file, error };
}
