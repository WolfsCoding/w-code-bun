import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { open, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { LONGEST } from "./activity";

const POLL = 250;
// Claude can start a command without ever writing its file.
const LOOKS = 40;
/** Only the end of an output is shown, so more than this at once is skipped. */
const MOST = 256 * 1024;

/** Where Claude Code keeps the output of running commands. This is no public interface of it. */
export function outputRoot(env: Record<string, string | undefined>, cwd: string) {
  const own = env.CLAUDE_CODE_TMPDIR?.trim();
  if (process.platform === "win32")
    return resolve(cwd, own || env.TEMP || env.TMP || tmpdir(), "claude");
  // On macOS Claude Code does not follow TMPDIR.
  const usual = process.platform === "darwin" ? "/tmp" : env.TMPDIR || env.TMP || env.TEMP || "/tmp";
  return resolve(cwd, own || usual, `claude-${process.getuid?.()}`);
}

async function find(root: string, session: string, task: string) {
  for (const project of await readdir(root).catch(() => [])) {
    const path = join(root, project, session, "tasks", task + ".output");
    const file = await open(path).catch(() => undefined);
    if (file) return file;
  }
}

/**
 * Follows the file a running command prints into, because Claude itself only reports the output at
 * the end. Ends with `signal`. A file that never shows up is no error: the result still comes.
 */
export async function followOutput(
  at: { root: string; session: string; task: string },
  print: (text: string) => void,
  signal: AbortSignal,
) {
  const pause = () => new Promise((resolve) => setTimeout(resolve, POLL));
  let file = await find(at.root, at.session, at.task);
  for (let look = 1; !file; look++) {
    if (look === LOOKS) return;
    await pause();
    if (signal.aborted) return;
    file = await find(at.root, at.session, at.task);
  }
  try {
    let decoder = new TextDecoder();
    let offset = 0;
    while (!signal.aborted) {
      const size = Math.max(offset, (await file.stat()).size);
      const skipped = size - offset > MOST;
      if (skipped) {
        offset = size - MOST;
        decoder = new TextDecoder();
      }
      const { buffer, bytesRead } = await file.read(
        Buffer.alloc(size - offset),
        0,
        size - offset,
        offset,
      );
      offset += bytesRead;
      let text = decoder.decode(buffer.subarray(0, bytesRead), { stream: true });
      // The first line after a gap is cut off, and must not run on from the line before the gap.
      if (skipped) text = "\n" + text.slice(text.indexOf("\n") + 1);
      if (signal.aborted) return;
      if (text) print(text);
      await pause();
    }
  } finally {
    await file.close();
  }
}

const END = 64 * 1024;
function endOf(path: string) {
  try {
    const file = openSync(path, "r");
    try {
      const { size } = fstatSync(file);
      const bytes = Buffer.alloc(Math.min(size, END));
      const read = readSync(file, bytes, 0, bytes.length, size - bytes.length);
      return bytes.toString("utf8", 0, read);
    } finally {
      closeSync(file);
    }
  } catch {}
}

/**
 * What a finished command printed. The text Claude hands its model leaves out most of a long
 * output. Undefined for a failed command, whose output is only in that text.
 */
export function printedBy(result: unknown) {
  if (!result || typeof result !== "object" || !("stdout" in result)) return;
  const { stdout, stderr, persistedOutputPath } = result as Record<string, unknown>;
  if (typeof stdout !== "string") return;
  const end = typeof persistedOutputPath === "string" ? endOf(persistedOutputPath) : undefined;
  if (end) return stdout.slice(0, LONGEST / 2) + "\n…\n" + end;
  return [stdout, typeof stderr === "string" ? stderr : ""].filter(Boolean).join("\n");
}
