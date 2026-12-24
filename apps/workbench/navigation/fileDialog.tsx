import type { Workspace } from "../app/workspace";
import type { Dialog, Pick, Picked } from "../ui/dialogs";
import { FileIcon } from "../explorer/FileIcon";
import { filePicks, splitRange } from "./quickOpen";

type Open = (path: string, line?: number, column?: number) => void;
type Options = {
  ws: Workspace;
  value?: string;
  recent: string[];
  open: Open;
  openToSide?: Open;
  commands: (value: string) => void;
};

// W Code's Go to File, scoped to the current thread's checkout. The listing is read
// once per opening, like W Code's per-picker file query cache.
export function fileDialog({ ws, value, recent, open, openToSide, commands }: Options): Dialog {
  let files: { paths: string[]; truncated: boolean; error?: string } | undefined;
  const loading = ws.call("files").then(
    (result) => (files = result),
    (error: Error) => (files = { paths: [], truncated: false, error: error.message }),
  );
  function picked(query: string): Picked {
    const { range } = splitRange(query);
    const at = (run?: Open) => run && ((path: string) => () => run(path, range?.line, range?.column));
    const opener = at(open)!;
    const side = at(openToSide);
    const picks = filePicks(query, recent, files?.paths ?? []).map((p): Pick => ({
      ...p,
      icon: <FileIcon path={p.path} />,
      open: opener(p.path),
      side: side?.(p.path),
      background: opener(p.path),
    }));
    const note = files?.error
      ? "Files unavailable: " + files.error
      : files?.truncated
        ? "Showing matches from the first 10,000 files."
        : undefined;
    return { picks, note };
  }
  return {
    title: "Go to File",
    placeholder: "Search files by name (append : to go to line)",
    items: [],
    value,
    pick(query) {
      if (query.startsWith(">")) {
        commands(query.slice(1));
        return { picks: [] };
      }
      const now = picked(query);
      if (files || !splitRange(query).filter.trim()) return now;
      return { ...now, pending: loading.then(() => picked(query)) };
    },
  };
}
