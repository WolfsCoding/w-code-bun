# Integrated terminal

Use **Terminal** from the command palette, the rail above Settings, or Ctrl+J. A tab starts in the folder of the selected thread, and each thread has its own tabs. Without a selected thread there is no terminal. On Windows the default is Windows PowerShell without a startup profile. The chevron also offers Command Prompt with AutoRun disabled. A project action runs in Command Prompt on Windows, where `a && b` works as in other shells, or in PowerShell when the thread works in a network folder. The shell runs as the current OS user and can access files outside the project. Use trusted projects and keep the local workbench URL private.

| Action | Windows |
| --- | --- |
| Show or hide | Ctrl+J or Ctrl+backtick |
| New tab in the current pane | Ctrl+N with shell focus, or Ctrl+Shift+backtick |
| Split right or down | Ctrl+D or Ctrl+Shift+D |
| Previous or next terminal | Ctrl+Alt+[ or Ctrl+Alt+] |
| Close with confirmation | Ctrl+W or middle-click a tab |
| Interrupt, or copy a selection | Ctrl+C |
| Paste | Ctrl+V |
| Select all | Ctrl+Shift+A |
| Start or end of scrollback | Ctrl+Shift+Home or Ctrl+Shift+End |

Drag the top edge to resize the panel. Double-click to restore its default height. Drag between splits to resize them. Right-click a tab for terminal actions. The minus button hides the panel. Hiding or changing threads preserves running processes and up to 5,000 lines of local scrollback per tab. Closing the tab, reloading the page, or closing the window ends the session. A shell that exits can be relaunched in the same tab.

The built-in desktop and local web entry points explicitly enable the terminal. So does a custom frontend that replaces the workbench. One in a separate window has it disabled. Each socket requires the exact loopback Host and Origin and the window's capability in its first frame. The host chooses the working directory and executable. Each authenticated socket controls one Bun PTY. Terminal history is outside the workbench database. The shell may store history according to its own settings.

## Windows verification

Run `bun test packages/host/terminal.test.ts` for access checks and real process lifetime tests. Run `bun run build:web` followed by `bun scripts/terminal.ts` for the disposable Orbit workbench test with Playwright Chromium installed. Optionally set `WCB_TERMINAL_SHOTS` to an output directory for captures. The Windows test uses PowerShell and Command Prompt. Other platforms have not been verified.
