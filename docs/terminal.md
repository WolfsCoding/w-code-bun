# Integrated terminal

Use **Terminal** from the command palette, the rail above Settings, or Ctrl+J. A tab starts in the folder of the selected thread, and each thread has its own tabs. Without a selected thread there is no terminal. On Windows the default is Windows PowerShell without a startup profile. The chevron also offers Command Prompt with AutoRun disabled, and PowerShell 7, Git Bash and WSL when they are installed. **Settings → General → Terminal** picks another default and adds shells of your own by name, full path and arguments. Quote an argument that holds spaces. To start PowerShell 7 with your profile, add `pwsh.exe` with `-NoLogo` as its only argument. On macOS and Linux the default is `$SHELL`. A project action runs in Command Prompt on Windows, where `a && b` works as in other shells, or in PowerShell when the thread works in a network folder. The shell runs as the current OS user and can access files outside the project. Use trusted projects and keep the local workbench URL private.

A project can share actions in its [w.json](project-config.md). An action can also run by itself: when a worktree is created, when the last open thread in a worktree settles, or both. **Wait for it to finish before the agent starts** keeps what you send in the queue until the setup ends with exit code 0. If it fails, the message stays there, and **Relaunch** in the terminal or **Resume** in the queue continues. These commands run in a terminal of the thread that ends with them, so their output and exit code stay visible. The tab of a settle action closes when it succeeds. Settle actions never run in the project folder. **Stop this action when the thread settles** ends a server with its thread. An action with a preview URL has **Open preview** in the actions menu, and can open the page once its server answers. The address is HTTPS or on this computer.

Every terminal has `WCODE_PROJECT_ROOT`, the project folder, and `WCODE_WORKTREE_PATH`, the worktree, which is empty in the project folder.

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
| Find in the output | Ctrl+Shift+F |
| Start or end of scrollback | Ctrl+Shift+Home or Ctrl+Shift+End |

Drag the top edge to resize the panel. Double-click to restore its default height. Drag between splits to resize them. Right-click a tab for terminal actions. The minus button hides the panel. Hiding, changing threads or reloading the page keeps the shells running, with up to 5,000 lines of scrollback per tab. A reload brings back the tabs and splits of every thread. Closing the tab, deleting its thread, removing its project or closing the app ends the shell. In the browser the app is the `bun run web` process, so a closed browser tab leaves the shells running until that ends. A shell that exits can be relaunched in the same tab, and keeps its output until then.

Ctrl+click opens a link, or ⌘+click on a Mac. Web addresses open in the browser. A file opens in the editor, at the line and column when the output names them, as in `src/app.ts:12:5`, `app.cs(12,5)` or `"app.py", line 12`. Only files inside the thread's folder become links. A relative path is read from the folder in the shell's prompt, then from the thread's folder. PowerShell shows that folder as chips and drops the first ones when the terminal is narrow. A prompt you define yourself, and the prompt of a shell from Settings, stays as it is. Links that programs mark with OSC 8 follow the same rules.

A shell shows in one window at a time. A second window that opens the workbench takes it over, and **Reconnect** in the first takes it back.

**Find** searches the output of one terminal, with its scrollback, and starts at the newest match. Enter goes to the next one and Shift+Enter to the one before. It ignores case, and finds text that wraps onto the next line.

Scrolling up holds the view while new output comes in. The arrow at the bottom right goes back to the latest output.

Right-click the output for its menu. **Add to Chat** puts the selected lines into the thread's next message as a text attachment, and output over 32 KB as a file the agent opens. A program that reads the mouse, such as `vim`, gets the right click itself. Hold Shift for the menu then.

The built-in desktop and local web entry points explicitly enable the terminal. So does a custom frontend that replaces the workbench. One in a separate window has it disabled. Each socket requires the exact loopback Host and Origin and the window's capability in its first frame, whether it opens a shell or returns to one. The page names a shell and a workspace folder. The host runs that shell only if it found it on this computer or the settings list it, and only in a folder it has open. It owns the PTYs and follows their output with a headless xterm.js, so a page that returns gets the screen and scrollback as they are now. All of it is in memory and outside the workbench database. The shell may store history according to its own settings.

## Windows verification

Run `bun test packages/host/src/terminal/terminal.test.ts` for access checks and real process lifetime tests. Run `bun run build:web` followed by `bun apps/workbench/scripts/checks/terminal/terminal.ts`, `bun apps/workbench/scripts/checks/terminal/terminal-sessions.ts` for reloads, `bun apps/workbench/scripts/checks/terminal/terminal-links.ts` for links, `bun apps/workbench/scripts/checks/terminal/terminal-output.ts` for reading the output and `bun apps/workbench/scripts/checks/terminal/terminal-shells.ts` for the choice of shell. They use a disposable Orbit workbench and need Playwright Chromium. Optionally set `WCB_TERMINAL_SHOTS` to an output directory for captures. The Windows test uses PowerShell and Command Prompt. Other platforms have not been verified.
