import { useEffect, useState } from "react";
import { formatBytes } from "../../../packages/diagnostics";
import type { Storage, StoragePart } from "../../../packages/protocol";
import { call } from "../api";
import { ConfirmDialog, type Confirmation } from "../dialogs";
import { Group, Row } from "./Controls";

const counted = (count: number, one: string, many = one + "s") => `${count} ${count === 1 ? one : many}`;
type Question = Pick<Confirmation, "title" | "description" | "confirmLabel">;
const parts: {
  part: StoragePart;
  title: string;
  about: (use: { count: number }) => string;
  question: (use: { bytes: number; count: number }) => Question;
}[] = [
  {
    part: "usage",
    title: "Usage from session logs",
    about: ({ count }) =>
      `What the Usage page read from the logs of ${counted(count, "Claude Code and Codex session")}.`,
    question: ({ count }) => ({
      title: "Clear usage from session logs?",
      description: `This deletes the models, folders, times and token counts W Code read from ${counted(count, "session")}. The logs themselves are not touched. Usage is read again from logs that still exist, but usage from logs Claude Code or Codex has already deleted is gone for good. Usage of turns run in W Code stays.`,
      confirmLabel: "Clear usage",
    }),
  },
  {
    part: "space",
    title: "Unused database space",
    about: () => "Room left by deleted data. Compacting gives it back to the computer.",
    question: ({ bytes }) => ({
      title: "Compact the database?",
      description: `This rewrites the database without its ${formatBytes(bytes)} of unused space. Nothing you can see is deleted. W Code does not respond while it works, a few seconds for a very large database.`,
      confirmLabel: "Compact",
    }),
  },
  {
    part: "log",
    title: "Diagnostics log",
    about: () => "Events for the diagnostics report, and the last report saved from the desktop app.",
    question: () => ({
      title: "Clear the diagnostics log?",
      description:
        "This deletes W Code's log of starts, turn results and errors, and the last report saved in its folder. If you want to report a problem, save the report somewhere else first.",
      confirmLabel: "Clear log",
    }),
  },
  {
    part: "secrets",
    title: "Secrets added to messages",
    about: ({ count }) => counted(count, "file") + ". Each is deleted after 24 hours.",
    question: ({ count }) => ({
      title: "Delete secrets added to messages?",
      description: `This deletes ${counted(count, "private file")} holding secrets you added to messages in the last 24 hours. An agent that still needs one can't read it anymore. Tokens of MCP servers and quota sources stay.`,
      confirmLabel: "Delete secrets",
    }),
  },
  {
    part: "temporary",
    title: "Leftover temporary files",
    about: ({ count }) =>
      counted(count, "folder") + " older than a day, from turns that ended without cleaning up.",
    question: ({ count }) => ({
      title: "Delete leftover temporary files?",
      description: `This deletes ${counted(count, "folder")} in the system's temporary folder. They hold copies of images sent to agents, and files used to write titles and commit messages. The images in your threads stay.`,
      confirmLabel: "Delete files",
    }),
  },
];

export function StorageUse({ threads }: { threads: number }) {
  const [use, setUse] = useState<Storage>();
  const [failure, setFailure] = useState("");
  const [asking, ask] = useState<(typeof parts)[number]>();
  useEffect(() => {
    let active = true;
    call("storage")
      .then((next) => active && setUse(next))
      .catch((error: Error) => active && setFailure(error.message));
    return () => {
      active = false;
    };
  }, []);
  const total = use && parts.reduce((sum, { part }) => sum + use[part].bytes, use.kept + use.window);
  return (
    <>
      <Group title="Storage">
        <Row
          id="storage"
          title="Workspace storage"
          description={
            use
              ? `In ${use.folder} on this computer. Your projects and worktrees are not counted.`
              : failure || "Checking…"
          }
        >
          {total !== undefined && formatBytes(total)}
        </Row>
        {use && (
          <>
            <Row
              id="storage-kept"
              title="Threads and settings"
              description={`${counted(threads, "thread")} with their turns, drafts and checkpoints, and your settings. Nothing here clears them.`}
            >
              {formatBytes(use.kept)}
            </Row>
            {use.window > 0 && (
              <Row
                id="storage-window"
                title="Window data"
                description="The cache of the desktop window. The system's web view manages it."
              >
                {formatBytes(use.window)}
              </Row>
            )}
            {parts.map((item) => {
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
                    {item.part === "space" ? "Compact…" : "Clear…"}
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
