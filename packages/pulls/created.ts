// Which pull requests a command opened follows T3 Code's PullRequestSyncReactor.ts. See NOTICE.md.
import { pullReference, type PullRef } from "./model";

const START =
  "(?:^|[;&|({`\\n]|\\b(?:do|then|else)\\s)\\s*(?:(?:\\w+=\\S*|env|time|nohup|timeout\\s+\\S+)\\s+)*";
const creates = RegExp(START + "(gh\\s+pr|glab\\s+mr|src\\s+pr)\\s+(?:create|new)(?=$|[\\s;&|)])", "g");
/** Their output has the addresses of other pull requests. */
const lists = /\b(?:gh\s+(?:pr\s+(?:list|status)|search\s+prs|api)|glab\s+(?:mr\s+list|api))\b/;

/** Codex runs a command as `/bin/zsh -lc '…'`, or as `pwsh.exe -Command '…'` on Windows. */
const wrapper =
  /^\s*(?:"[^"]*[\\/])?(?:[^\s"]*[\\/])?(?:(?:ba|z|da|k)?sh|pwsh|powershell)(?:\.exe)?"?(?:\s+-(?!l?c\b|command\b)\w+(?:\s+Bypass)?)*\s+-(?:l?c|command)\s+(?=["'])([^]*)$/i;
const piece = /"((?:\\[^]|[^"\\])*)"|'([^']*)'|\\([^])|([^])/g;
function script(command: string) {
  const wrapped = wrapper.exec(command)?.[1];
  if (wrapped === undefined) return command;
  return [...wrapped.matchAll(piece)]
    .map(
      ([, double, single, escaped, bare]) =>
        double?.replace(/\\(["\\$`])/g, "$1") ?? single ?? escaped ?? bare,
    )
    .join("");
}

const HEREDOC = "<<-?[ \\t]*(['\"]?)(\\w+)";
const carried = RegExp(
  [
    // A here-string of PowerShell.
    "@(['\"])\\r?\\n[^]*?\\n\\1@",
    // A quoted text, in which `$(cat <<EOF` can hold quotes of its own.
    `"(?:\\$\\([^"()<]*${HEREDOC}\\2[^]*?\\n[ \\t]*\\3[ \\t]*(?=\\n|$)|\\\\[^]|[^"\\\\])*(?:"|$)`,
    "'[^']*(?:'|$)",
    "(?<=^|[\\s;&|(])#[^\\n]*",
    "\\\\[^]",
  ].join("|"),
  "g",
);
const heredoc = RegExp(`(${HEREDOC}\\2[^\\n]*)(\\n[^]*?(?:\\n[ \\t]*\\3[ \\t]*(?=\\n|$)|$))`, "g");
const blank = (text: string) => "_".repeat(text.length);
/** The script with everything it only carries, such as quoted text, blanked out in place. */
const code = (text: string) =>
  text
    .replace(heredoc, (_all, opener: string, _quote, _tag, body: string) => opener + blank(body))
    .replace(carried, blank);

/**
 * The pull requests a shell command opened: addresses on lines of their own in the output of a
 * command that runs `gh pr create` or its like. More of them than it opened means that something
 * else printed some, so none is taken.
 */
export function pullsCreatedBy(command: string, output: string): (PullRef & { url: string })[] {
  if (!/\bpr\b|\bmr\b/.test(command)) return [];
  const text = script(command);
  const masked = code(text);
  const tools = [...masked.matchAll(creates)].map((match) => match[1].split(/\s/)[0]);
  if (!tools.length) return [];
  let others = "";
  let start = 0;
  for (const part of masked.split(/(&&|\|\||[;|\n])/)) {
    if (part.search(creates) < 0) {
      if (lists.test(part)) return [];
      others += text.slice(start, start + part.length) + "\n";
    }
    start += part.length;
  }
  const found = new Map<string, PullRef & { url: string }>();
  for (const [, url] of output.matchAll(/^[ \t]*(https:\/\/\S+)[ \t\r]*$/gm)) {
    const ref = pullReference(url);
    if (!ref || !tools.some((tool) => (tool === "gh") === !ref.host)) continue;
    // One that another command names, as `gh pr view 12` does, was there before.
    if (RegExp(`(?:^|[\\s#/=("'])${ref.number}(?=$|[\\s);&|/"'])`).test(others)) continue;
    found.set(url, { ...ref, url });
  }
  return found.size > tools.length ? [] : [...found.values()];
}
