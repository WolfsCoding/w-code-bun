import { expect, test } from "bun:test";
import { pullsCreatedBy } from "./created";

const url = (number: number) => `https://github.com/owner/repository/pull/${number}`;
const cases: [name: string, command: string, output: string, linked: number[]][] = [
  [
    "a plain create",
    'gh pr create --base main --title "fix: 7 things" --body-file /tmp/body.md',
    url(124) + "\n",
    [124],
  ],
  [
    "a Codex shell wrapper after a push",
    '/bin/zsh -lc "git push -u origin feature 2>&1 | tail -2 && gh pr create --fill"',
    `remote:      https://github.com/owner/repository/pull/new/feature\n${url(124)}`,
    [124],
  ],
  [
    "Codex on Windows",
    `"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -NoProfile -Command 'git push; gh pr create --fill'`,
    url(124) + "\r\n",
    [124],
  ],
  [
    "a here-string of PowerShell",
    "gh pr create --title x --body @'\nIt's like gh pr list\n'@",
    url(124),
    [124],
  ],
  [
    "an older pull request read in the same command",
    "gh pr view 120 --json url --jq .url && gh pr create --fill",
    `${url(120)}\n${url(124)}`,
    [124],
  ],
  [
    "a GitLab merge request",
    "glab mr create --fill --yes",
    "!3 Fix the thing (feature)\n https://gitlab.com/owner/repository/-/merge_requests/3\n",
    [3],
  ],
  [
    "a quoted heredoc with a lone quote that mentions a listing command",
    'gh pr create --title "x" --body "$(cat <<\'EOF\'\nA 5" margin; see gh pr status\nuses gh api\nEOF\n)"',
    url(42),
    [42],
  ],
  ["a body piped in", "cat <<EOF | gh pr create -t x -F -\ngh pr list\nEOF", url(42), [42]],
  ["an address kept in a variable", "url=$(gh pr create --fill)\necho $url", url(42), [42]],
  ["a read with no create", "gh pr view 124 --json url --jq .url", url(124), []],
  ["text about a create", `echo "gh pr create"; echo ${url(9)}`, url(9), []],
  ["a commented create", `# gh pr create\necho x`, url(9), []],
  ["a list beside it", "gh pr create --fill; gh pr list --json url", url(9), []],
  [
    "more addresses than it opened",
    "gh pr view --json url --jq .url && gh pr create --fill",
    `${url(120)}\n${url(124)}`,
    [],
  ],
  [
    "a merge request a GitHub command cannot have opened",
    "gh pr create --fill",
    "https://gitlab.com/owner/repository/-/merge_requests/3",
    [],
  ],
];
test.each(cases)("finds what a command opened: %s", (_name, command, output, linked) => {
  expect(pullsCreatedBy(command, output).map((pull) => pull.number)).toEqual(linked);
});
