// Follows MissingWorkspaceWarning in T3 Code's ThreadWorkspaceDialog.tsx. See licenses/t3code.txt.
import { useEffect, useRef, useState } from "react";
import { FolderX } from "lucide-react";
import type { Project, Thread } from "../../../packages/protocol";
import { call } from "../app/api";
import { Banner } from "../chat/Banner";
import type { WorkbenchDialog } from "../ui/dialogs";

/** `root` while there is no folder at it. Asked for each thread and when the window gets the focus. */
export function useMissingFolder(root: string | undefined, thread: string, returned: () => void) {
  const [missing, setMissing] = useState<string>();
  const [checking, setChecking] = useState(false);
  const latest = useRef({ root, missing, returned });
  latest.current = { root, missing, returned };
  async function check() {
    if (!root) return;
    const gone = await call("folderMissing", root).catch(() => false);
    if (latest.current.root !== root) return;
    if (!gone && latest.current.missing === root) latest.current.returned();
    setMissing(gone ? root : undefined);
  }
  useEffect(() => {
    void check();
    window.addEventListener("focus", check);
    return () => window.removeEventListener("focus", check);
  }, [root, thread]);
  return {
    root: missing === root ? missing : undefined,
    checking,
    check() {
      setChecking(true);
      void check().finally(() => setChecking(false));
    },
  };
}
export type MissingFolder = ReturnType<typeof useMissingFolder>;

export function MissingFolderNotice({
  folder: { root, checking, check },
  thread,
  projects,
  scratch,
  show,
  changeFolder,
  move,
}: {
  folder: MissingFolder;
  thread: Thread;
  projects: Project[];
  /** The project of the threads without one. */
  scratch?: string;
  show: (dialog: WorkbenchDialog) => void;
  changeFolder: (project: Project) => void;
  move: (project: Project) => void;
}) {
  const none = projects.find((project) => project.id === scratch);
  const own = projects.find((project) => project.id === thread.project && project !== none);
  return (
    <Banner tone="warning" icon={<FolderX />} title="Workspace folder missing" detail={root}>
      {own && (
        <button onClick={() => (thread.worktree ? move(own) : changeFolder(own))}>
          {thread.worktree ? "Use project folder" : "Change project folder"}
        </button>
      )}
      {none && (
        <button
          onClick={() =>
            show({
              title: "Continue without project?",
              description: "This thread will continue in an empty folder. Its conversation stays here.",
              confirmLabel: "Continue",
              onConfirm: () => move(none),
            })
          }
        >
          Continue without project
        </button>
      )}
      <button disabled={checking} onClick={check}>
        {checking ? "Checking…" : "Check again"}
      </button>
    </Banner>
  );
}
