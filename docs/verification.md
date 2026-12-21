# W Midnight comparison

Open the [current W Code reference](w-code-current.png), the [browser replica](workbench.png) or the [Electrobun WebView2 capture](desktop.png). The [older marketing screenshot](w-code.png) is retained for historical context.

The two browser captures show the Orbit project at 1550 × 824 with the same search file and conversation text. The W Code reference uses a simulated provider and masks the machine label. The replica uses local test data. These fixtures never enter a real workspace.

## What changed

W Code sets the composer background at runtime. The replica now applies the W Midnight input color at 80% opacity over the panel. The right activity rail uses the window color (#26282C) and highlights its selected button in #47494D. The palette comes from W Code’s wc-midnight.json and the runtime overrides in wc-threads.

Run `bun scripts/compare.ts` from the repository root to compare the checked-in browser images. The script counts a pixel when any RGB channel differs by more than 12 levels out of 255. Smaller percentages indicate fewer visible differences in that region.

| Region | Before (f79e5f2) | 337b86b | Custom editor |
| --- | ---: | ---: | ---: |
| Composer | 98.09% | 7.14% | 7.14% |
| Activity rail | 90.69% | 4.18% | 4.18% |
| Full viewport | 17.66% | 11.93% | 9.55% |

The counts include text, icons, and layout. W Code shows one thread and one tab with the cursor on line 1. This replica capture has five threads, two tabs and the cursor on line 14. The custom editor uses a lightweight tokenizer and open-buffer suggestions. It lacks language services. W Code also shows a work log, thread status, pull requests and issues. These differences prevent an exact visual match. This comparison measures a single screen and says nothing about feature completeness.

## W Code

![Current W Code with Orbit](w-code-current.png)

## W Code Bun

![W Code Bun with Orbit](workbench.png)

## Other views

[Focused composer with enabled send and hovered thread](composer.png) · [Extension store](extensions.png) · [Explorer](explorer.png) · [Desktop](desktop.png)

## Test scope

- Bun tests cover provider stream parsing and aborts, text editing, highlighting and keyboard commands, filesystem validation, Git, host authorization, custom UI state isolation and manifest validation.
- The integration script checks draft recovery and save, local extensions, concurrent simulated providers, reply handoff, cancellation, fork, search, refresh after external changes, relaunch and the example frontend.
- Native automation attaches Playwright to a disposable Windows WebView2 profile, saves a change, checks the file on disk, undoes it, verifies the original bytes, installs an extension, switches files and closes the application.
- Provider adapters were exercised with test CLIs. Authenticated inference, non-Windows packaging and remote hosting have not been verified.
