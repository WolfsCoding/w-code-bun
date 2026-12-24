import { useEffect, useState } from "react";
import { formatBytes } from "../../../packages/diagnostics";
import type { Storage, StoragePart } from "../../../packages/protocol";
import { call } from "../app/api";
import { ConfirmDialog, type Confirmation } from "../ui/dialogs";
import { counted, t } from "../i18n";
import { Group, Row } from "./Controls";

type Question = Pick<Confirmation, "title" | "description" | "confirmLabel">;
type Part = {
  part: StoragePart;
  title: string;
  about: (use: { count: number }) => string;
  question: (use: { bytes: number; count: number }) => Question;
};
const parts = (): Part[] => [
  {
    part: "usage",
    title: t("Usage from session logs"),
    about: ({ count }) =>
      counted(
        count,
        "What the Usage page read from the logs of {count} Claude Code and Codex session.",
        "What the Usage page read from the logs of {count} Claude Code and Codex sessions.",
      ),
    question: ({ count }) => ({
      title: t("Clear usage from session logs?"),
      description: counted(
        count,
        "This deletes the models, folders, times and token counts W Code read from {count} session. The logs themselves are not touched. Usage is read again from logs that still exist, but usage from logs Claude Code or Codex has already deleted is gone for good. Usage of turns run in W Code stays.",
        "This deletes the models, folders, times and token counts W Code read from {count} sessions. The logs themselves are not touched. Usage is read again from logs that still exist, but usage from logs Claude Code or Codex has already deleted is gone for good. Usage of turns run in W Code stays.",
      ),
      confirmLabel: t("Clear usage"),
    }),
  },
  {
    part: "space",
    title: t("Unused database space"),
    about: () => t("Room left by deleted data. Compacting gives it back to the computer."),
    question: ({ bytes }) => ({
      title: t("Compact the database?"),
      description: t(
        "This rewrites the database without its {size} of unused space. Nothing you can see is deleted. W Code does not respond while it works, a few seconds for a very large database.",
        { size: formatBytes(bytes) },
      ),
      confirmLabel: t("Compact"),
    }),
  },
  {
    part: "log",
    title: t("Diagnostics log"),
    about: () => t("Events for the diagnostics report, and the last report saved from the desktop app."),
    question: () => ({
      title: t("Clear the diagnostics log?"),
      description: t(
        "This deletes W Code's log of starts, turn results and errors, and the last report saved in its folder. If you want to report a problem, save the report somewhere else first.",
      ),
      confirmLabel: t("Clear log"),
    }),
  },
  {
    part: "secrets",
    title: t("Secrets added to messages"),
    about: ({ count }) =>
      counted(
        count,
        "{count} file. Each is deleted after 24 hours.",
        "{count} files. Each is deleted after 24 hours.",
      ),
    question: ({ count }) => ({
      title: t("Delete secrets added to messages?"),
      description: counted(
        count,
        "This deletes {count} private file holding secrets you added to messages in the last 24 hours. An agent that still needs one can't read it anymore. Tokens of MCP servers and quota sources stay.",
        "This deletes {count} private files holding secrets you added to messages in the last 24 hours. An agent that still needs one can't read it anymore. Tokens of MCP servers and quota sources stay.",
      ),
      confirmLabel: t("Delete secrets"),
    }),
  },
  {
    part: "temporary",
    title: t("Leftover temporary files"),
    about: ({ count }) =>
      counted(
        count,
        "{count} folder older than a day, from turns that ended without cleaning up.",
        "{count} folders older than a day, from turns that ended without cleaning up.",
      ),
    question: ({ count }) => ({
      title: t("Delete leftover temporary files?"),
      description: counted(
        count,
        "This deletes {count} folder in the system's temporary folder. They hold copies of images sent to agents, and files used to write titles and commit messages. The images in your threads stay.",
        "This deletes {count} folders in the system's temporary folder. They hold copies of images sent to agents, and files used to write titles and commit messages. The images in your threads stay.",
      ),
      confirmLabel: t("Delete files"),
    }),
  },
];

export function StorageUse({ threads }: { threads: number }) {
  const [use, setUse] = useState<Storage>();
  const [failure, setFailure] = useState("");
  const [asking, ask] = useState<Part>();
  useEffect(() => {
    let active = true;
    call("storage")
      .then((next) => active && setUse(next))
      .catch((error: Error) => active && setFailure(error.message));
    return () => {
      active = false;
    };
  }, []);
  const all = parts();
  const total = use && all.reduce((sum, { part }) => sum + use[part].bytes, use.kept + use.window);
  return (
    <>
      <Group title={t("Storage")}>
        <Row
          id="storage"
          title={t("Workspace storage")}
          description={
            use
              ? t("In {folder} on this computer. Your projects and worktrees are not counted.", {
                  folder: use.folder,
                })
              : failure || t("Checking…")
          }
        >
          {total !== undefined && formatBytes(total)}
        </Row>
        {use && (
          <>
            <Row
              id="storage-kept"
              title={t("Threads and settings")}
              description={counted(
                threads,
                "{count} thread with its turns, drafts, files and checkpoints, and your settings. Nothing here clears them.",
                "{count} threads with their turns, drafts, files and checkpoints, and your settings. Nothing here clears them.",
              )}
            >
              {formatBytes(use.kept)}
            </Row>
            {use.window > 0 && (
              <Row
                id="storage-window"
                title={t("Window data")}
                description={t("The cache of the desktop window. The system's web view manages it.")}
              >
                {formatBytes(use.window)}
              </Row>
            )}
            {all.map((item) => {
              const { bytes, count } = use[item.part];
              return (
                <Row
                  key={item.part}
                  id={"storage-" + item.part}
                  title={item.title}
                  description={item.about(use[item.part])}
                >
                  {formatBytes(bytes)}
                  <button
                    className="pref-action"
                    aria-label={item.question(use[item.part]).confirmLabel + "…"}
                    disabled={!bytes && !count}
                    onClick={() => ask(item)}
                  >
                    {item.part === "space" ? t("Compact…") : t("Clear…")}
                  </button>
                </Row>
              );
            })}
          </>
        )}
      </Group>
      {asking && use && (
        <ConfirmDialog
          dialog={{
            ...asking.question(use[asking.part]),
            destructive: asking.part !== "space",
            onConfirm: async () => setUse(await call("clearStorage", asking.part)),
          }}
          close={() => ask(undefined)}
        />
      )}
    </>
  );
}
