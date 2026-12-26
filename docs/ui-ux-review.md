# Workbench UI and UX review

The target is a mean of at least 90/100 across three independent judges. Each rates the same five views of the Orbit fixture in the desktop app's shared web UI. The workbench and focused draft are 1550 × 824, the compact split is 1060 × 690, and New Thread and General settings are 1366 × 768. These are expert assessments of rendered screens, separate from functional test results. They do not measure the mobile companion or native window controls.

Each category is worth 20 points. Means are rounded to one decimal after summing the judges' totals.

| Round | Opus 5.6 | Fable 5.2 | Astra 6.3 | Mean | Change |
| --- | ---: | ---: | ---: | ---: | ---: |
| 0 · Baseline | 69 | 68 | 74 | 70.3 | — |
| 1 · Layout and navigation | 78 | 72 | 89 | 79.7 | +9.3 |
| 2 · Reading and composing | 82 | 77 | 94 | 84.3 | +4.7 |
| 3 · Feedback and controls | 84 | 81 | 96 | 87.0 | +2.7 |
| 4 · Browsing before typing | 84 | 80 | 95 | 86.3 | −0.7 |
| 5 · File tree and edit proposals | 86 | 83 | 97 | 88.7 | +2.3 |
| 6 · Running tasks and approvals | 88 | 85 | 98 | 90.3 | +1.7 |

| Round | Judge | Hierarchy and polish | Readability and contrast | Navigation and discovery | Task flow and feedback | Responsive layout and accessibility | Total |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 0 | Opus 5.6 | 15 | 16 | 13 | 14 | 11 | 69 |
| 0 | Fable 5.2 | 15 | 14 | 13 | 14 | 12 | 68 |
| 0 | Astra 6.3 | 16 | 15 | 14 | 17 | 12 | 74 |
| 1 | Opus 5.6 | 16 | 16 | 15 | 16 | 15 | 78 |
| 1 | Fable 5.2 | 16 | 15 | 14 | 14 | 13 | 72 |
| 1 | Astra 6.3 | 18 | 17 | 19 | 18 | 17 | 89 |
| 2 | Opus 5.6 | 17 | 17 | 16 | 16 | 16 | 82 |
| 2 | Fable 5.2 | 16 | 15 | 16 | 15 | 15 | 77 |
| 2 | Astra 6.3 | 19 | 18 | 19 | 19 | 19 | 94 |
| 3 | Opus 5.6 | 17 | 17 | 17 | 16 | 17 | 84 |
| 3 | Fable 5.2 | 17 | 16 | 16 | 16 | 16 | 81 |
| 3 | Astra 6.3 | 19 | 18 | 20 | 20 | 19 | 96 |
| 4 | Opus 5.6 | 17 | 17 | 17 | 16 | 17 | 84 |
| 4 | Fable 5.2 | 16 | 16 | 17 | 15 | 16 | 80 |
| 4 | Astra 6.3 | 19 | 18 | 20 | 19 | 19 | 95 |
| 5 | Opus 5.6 | 17 | 18 | 17 | 17 | 17 | 86 |
| 5 | Fable 5.2 | 17 | 17 | 16 | 17 | 16 | 83 |
| 5 | Astra 6.3 | 19 | 19 | 20 | 20 | 19 | 97 |
| 6 | Opus 5.6 | 18 | 18 | 18 | 17 | 17 | 88 |
| 6 | Fable 5.2 | 17 | 17 | 17 | 18 | 16 | 85 |
| 6 | Astra 6.3 | 19 | 20 | 20 | 20 | 19 | 98 |

## Round 0 · Baseline at 1c4de666

At 1060 px, a 322 px sidebar and 488 px chat left only 180 px for code. The second tab disappeared. All three judges wanted a usable editor at this size, clearer action labels and less repetition in the thread list. Opus and Fable also wanted a direct route from agent replies to the files they describe. The sample conversation contains no recorded edit or test run.

## Round 1 · Layout and navigation

The compact editor grew from 180 to 508 px and both tabs fit. A thread drawer replaced the docked sidebar in compact split views. The default single-project list lost the repeated project and environment labels. New Thread, Commands, the sidebar footer and thread search gained labels. The composer gained a focus ring and visible permissions, and exact references to open files became links.

The judges still found a clipped line and a missing permission label at 1060 px. They also asked for clearer rail and chat actions, stronger file cues, and a less crowded prompt. Changes in the table are calculated from unrounded means.

## Round 2 · Reading and composing

Narrow editors gained automatic soft wrapping and a Wrap control. The rail gained text labels, and the chat header now names Fork and Side chat. File links gained a file icon. The permissions control stays in the same position in both new and existing threads. The composer exposes clickable shortcuts, and settings gained larger switches, clearer descriptions and a sticky search field.

The judges confirmed the compact fixes. They still wanted clearer reply actions, shortcuts while drafting, and an explanation for unavailable project tools before a thread starts.

## Round 3 · Feedback and controls

The compact editor reached 548 px. The command palette and chat shortcuts have distinct names. Drafting no longer hides the shortcuts. Reply actions and project controls gained labels. The permission menu opens above the button. The new thread screen explains when file tools become available.

From this round the judges also received the results of Chromium interaction checks. They asked to make project files directly available before typing, improve the spacing around replies and keep the effort level visible in compact mode.

## Round 4 · Browsing before typing

A new thread with a project workspace can open Files, Search and Changes immediately. The active file and tab count appear in compact thread rows. Reply actions are closer to their messages, and the compact composer shows both effort and the send shortcut.

The mean fell slightly when the review expanded to include the drawer, file tree, working thread and approval prompt. The judges confirmed the earlier fixes and identified a wide file tree, a dim running thread and an ambiguous choice between declining a request and stopping the agent. This round covers more states than the baseline.

## Round 5 · File tree and edit proposals

The file tree opens at 310 px and has a search field. Working threads have a more prominent status. The compact drawer focuses search on open, clears the query on Escape and returns focus to Threads on dismissal. Edit approvals show additions and removals when supplied, with a shortcut to inspect the file. Decline and Stop turn describe separate actions.

The review added light mode and a structured edit. The light theme's selected timestamp improved from 4.15 to 5.00 against its background. The judges wanted a more cautious treatment of edits without previews, running threads higher in the list and clearer wrapped code.

## Round 6 · Running tasks and approvals

The three-judge mean reached **90.3/100**, up **20.0 points** from baseline. Opus gained 19 points, Fable 17 and Astra 24. The 90-point threshold applies to the mean. Two judges rated the result below 90 individually.

Working threads moved above Recent, Draft gained a label, and the activity graph now opens on demand. The drawer has a close button and a stronger backdrop. Edit requests without a preview warn about the missing information and give Approve less emphasis. Proposed edits include line counts. Answered questions are marked. The short-window composer uses less space, and the editor gained a hanging indent and darker light-theme syntax colours.

The judges reviewed 13 views, including a live turn and a 775 × 412 viewport. They still found the compact toolbar crowded, with Send midway across its second row. The fixed continuation indent can sit to the left of deeply indented code. Large virtualized files use native wrapping to keep pointer selection aligned. A replacement supplied without a source position has no line numbers or surrounding context. Light settings, light edit approvals and screen-reader use were outside this scoring pass.

## Reproducing the checks

Run these commands from the repository root in PowerShell. Use a fresh output directory to keep the reviewed captures intact.

```powershell
bun run build:web
bun apps/web/scripts/checks/app/workbench-ux.ts artifacts/ux/recheck
$env:WCB_THREADBAR_SHOTS = "artifacts/ux/recheck/states"
bun apps/web/scripts/checks/threads/threadbar.ts
Remove-Item Env:WCB_THREADBAR_SHOTS
```

The checks use temporary workspaces and Chromium. The workbench check exercises editor wrapping, keyboard navigation, drawer dismissal, focus restoration, message shortcuts and opening files before drafting. It samples eight UI text groups against their CSS backgrounds in both themes and seven syntax groups in light mode. Minimum measured ratios were 5.23 in Midnight, 4.79 in Light and 5.05 for the sampled light syntax. These samples cover part of the interface. The threadbar check uses a scripted agent to exercise working, failure, retry, questions, approvals and reload. The judges assessed the captures and received check results. The ratings are subjective and the expanded coverage limits comparisons between rounds.
