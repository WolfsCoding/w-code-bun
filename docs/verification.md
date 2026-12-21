# Desktop comparison

Both captures use a 1550 × 824 viewport with the same Orbit example, the search file selected and the cursor on line 14. The conversation and example code are test fixtures. They are never inserted into a real workspace.

## Original W Code

![Original W Code marketing workspace](w-code.png)

## W Code Bun

![Electrobun WebView2 capture](desktop.png)

The 44 px title bar, 322 px thread panel, dark editor, rounded composer and right activity rail follow the reference. The central editor begins at x=330 in both captures. Monaco uses its own tokenizer, so some identifiers and keywords have different colors. The title bar shows the actual project and native window controls. The footer links to files and commands. The composer exposes parallel runs, a model picker and read-only access. The extension store has its own rail entry.

The smaller build omits the original terminal, voice input, editor splits, hosted PR and issue views, remote relay, and VS Code extension host.

## Other views

[Extension store](extensions.png) · [Explorer](explorer.png) · [Browser workbench](workbench.png)

## Test scope

- Bun tests cover provider stream parsing and aborts, Monaco editing and language services, filesystem validation, Git, host authorization, custom UI state isolation and manifest validation.
- The integration script checks draft recovery and save, local extensions, concurrent simulated providers, reply handoff, cancellation, fork, search, refresh after external changes, relaunch and the example frontend.
- Native automation attaches Playwright to a disposable Windows WebView2 profile, saves a change, checks the file on disk, undoes it, verifies the original bytes, installs an extension, switches files and closes the application.
- Provider adapters were exercised with test CLIs. Authenticated inference, non-Windows packaging and remote hosting have not been verified.
