import type { PullDetail, PullPage } from "@w-code/pulls/model";

// Adapted from T3 Code's shortenStatusComment.ts and pull request handlers.
// Code comes first, so that markup quoted in it stays text.
const MARKUP = /```[\s\S]*?```|`[^`\n]*`|(<!--[\s\S]*?-->)|(<details\b[^>]*>)|(<\/details\s*>)/gi;
const summaryOf = (details: string) =>
  /<summary\b[^>]*>([\s\S]*?)<\/summary\s*>/i
    .exec(details)?.[1]
    // The words of an icon can be the only ones that say "failed".
    .replace(/<img\b[^>]*\balt="([^"]*)"[^>]*>/gi, " $1 ")
    .replace(/<!--[\s\S]*?-->|<[^>]*>|&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim() || "Details";

/** Leaves out what a bot kept out of the first view: HTML comments and the inside of `<details>`. */
export function shortReport(body: string) {
  let short = "";
  let copied = 0;
  let depth = 0;
  let opened = 0;
  for (const { 0: text, 1: comment, 2: open, 3: close, index } of body.matchAll(MARKUP)) {
    const end = index + text.length;
    if (open) {
      if (!depth++) opened = index;
    } else if (close && depth) {
      if (--depth) continue;
      const details = body.slice(opened, end);
      const marker = `[${summaryOf(details)}: ${details.length} characters left out]`;
      if (marker.length >= details.length) continue;
      short += body.slice(copied, opened) + marker;
      copied = end;
    } else if (comment && !depth) {
      short += body.slice(copied, index);
      copied = end;
    }
  }
  return (short + body.slice(copied)).replace(/\n{3,}/g, "\n\n").trim();
}

const settled = ["SUCCESS", "SKIPPED", "NEUTRAL"];
/** A pull request without what only its page needs. `all` keeps every check and whole reports. */
export function pullForAgent(detail: PullDetail, all = false) {
  const { can: _, verdicts: _v, id: _i, service: _s, runs, events, labels, ...rest } = detail;
  const left = all ? runs : runs.filter((run) => !settled.includes(run.state));
  return {
    ...rest,
    labels: labels.map((label) => label.name),
    runs: left,
    ...(left.length < runs.length && { passedOrSkipped: runs.length - left.length }),
    events: events.map(({ bot, ...event }) =>
      bot && !event.state && !all ? { ...event, body: shortReport(event.body) } : event,
    ),
  };
}

export const listForAgent = ({ rows, total, next }: PullPage) => ({
  rows: rows.map(({ labels, ...row }) => ({ ...row, labels: labels.map((label) => label.name) })),
  total,
  next,
});

const MAX_PATCH = 8000;
const MAX_PAGE = 60_000;
type File = { filename: string; patch?: string };
/** Cuts long patches, and leaves the last ones out once the page is long. `path` gives one whole. */
export function patchesForAgent<T extends File>(files: T[], path?: string) {
  if (path !== undefined) {
    const file = files.find((item) => item.filename === path);
    if (!file) throw Error("That file is not on this page of the changes.");
    return [file];
  }
  let left = MAX_PAGE;
  return files.map((file) => {
    if (!file.patch) return file;
    const patch = file.patch.slice(0, Math.min(MAX_PATCH, left));
    left -= patch.length;
    const cut = file.patch.length - patch.length;
    return cut
      ? { ...file, patch: `${patch}\n… ${cut} more characters. Pass its name as \`path\` for all.` }
      : file;
  });
}
