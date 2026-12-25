# W Midnight comparison

Open the [current W Code reference](images/w-code-current.png), the [browser replica](images/workbench.png) or the [Electrobun WebView2 capture](images/desktop.png). The [older marketing screenshot](images/w-code.png) is retained for historical context.

The two browser captures show the Orbit project at 1550 × 824 with the same search file and conversation text. The W Code reference uses a simulated provider and masks the machine label. The replica uses local test data. These fixtures never enter a real workspace.

## What changed

W Code sets the composer background at runtime. The replica now applies the W Midnight input color at 80% opacity over the panel. The right activity rail uses the window color (#26282C) and highlights its selected button in #47494D. The palette comes from W Code’s wc-midnight.json and the runtime overrides in wc-threads.

Run `bun apps/workbench/scripts/compare.ts` to compare the checked-in browser images. The script counts a pixel when any RGB channel differs by more than 12 levels out of 255. Smaller percentages indicate fewer visible differences in that region.

| Region | Before (f79e5f2) | 337b86b | Custom editor |
| --- | ---: | ---: | ---: |
| Composer | 98.09% | 7.14% | 7.14% |
| Activity rail | 90.69% | 4.18% | 4.18% |
| Full viewport | 17.66% | 11.93% | 9.55% |

The checked-in workbench from ac7436b differs at 94,581 pixels (7.41% of the viewport), including 2.01% in the composer and 2.37% on the rail. The counts include text, icons and layout. W Code shows one thread and one tab with the cursor on line 1. This replica has five threads, two tabs and its cursor on line 14. The fixtures differ in provider, work log, permission label, and Git state. The replica has a local TS/JS worker, while the reference also displays editor actions and status entries still absent here. These counts describe one screen only.

A separate Orbit run at aa358f0 used a single thread, one tab and two simulated text replies submitted through the composer. The reference used a local ACP fixture. At the same threshold, 1.45% of the split viewport and 0.76% of the full-width viewport differed. Expanding the first work row revealed **Preparing workspace** on both sides. The expanded views differed at 1.25% of pixels, down from 2.59% at ac7436b. The replica checks the local checkout identity. Upstream also supports deferred workspace setup.

## Integrated workflows

Run `bun apps/workbench/scripts/checks/git/changes-hunks.ts` after verification to exercise hunk and line staging in a disposable repository. The test checks adjacent edits, the index and working file independently, and stale and unsaved file guards. The comparison test also verifies independent context expansion and synchronized scrolling across a 600-line replacement.

Use `bun run verify` for type checking, tests, the isolated desktop build and the main Chromium flow. With those web assets available, `bun apps/workbench/scripts/checks/git/review.ts` checks line alignment after insertion, expanding unchanged lines, synchronized scrolling, a dense rewrite with repeated lines, single-file and whole-checkpoint restore, undo after reload, stale conflicts, conflict comparison and another edit during overwrite confirmation. `bun apps/workbench/scripts/checks/chat/chat-demo.ts` reloads the client during an approval and checks that only one provider turn was submitted. It also withholds final snapshots, restarts the host and compares the recorded activity and timestamps with the recovered messages. Both use disposable local projects and simulated agents. `bun run screenshots` exercises browser and native interactions using the isolated build.

## W Code

![Current W Code with Orbit](images/w-code-current.png)

## W Code Bun

![W Code Bun with Orbit](images/workbench.png)

## Other views

[Focused composer with enabled send and hovered thread](images/composer.png) · [Extension store](images/extensions.png) · [Explorer](images/explorer.png) · [Desktop](images/desktop.png)

## Test scope

- Bun tests cover provider stream parsing and aborts, text editing, highlighting and keyboard commands, filesystem validation, Git, host authorization, custom UI state isolation and manifest validation.
- The integration script checks draft recovery and save, local extensions, concurrent simulated providers, reply handoff, cancellation, fork, search, refresh after external changes, relaunch and the example frontend.
- Native automation attaches Playwright to a disposable Windows WebView2 profile, saves a change, checks the file on disk, undoes it, verifies the original bytes, installs an extension, switches files, checks startup and reload for page errors and closes the application.
- Provider adapters were exercised with test CLIs. Authenticated inference, non-Windows packaging and remote hosting have not been verified.
