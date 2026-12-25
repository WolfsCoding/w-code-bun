# W Code Bun

W Midnight is the default theme. **Settings → Appearance** has the theme library, with separate choices for light and dark. Themes you create or import (W Code, T3 Code or VS Code theme JSON) are saved on this device.

A theme of your own can carry **Custom CSS**, set in the theme editor. After saving you see it for 15 seconds and choose whether to keep it. Otherwise it turns off by itself. **Ctrl+Alt+Shift+C** turns it off from anywhere, even when nothing on the page is visible. The colors are variables on `.workbench`, such as `--bg`, `--fg` and `--button`, and need `!important` to be replaced. The CSS cannot load files from the internet. Class names can change between versions.

A local coding workbench built with Bun, Electrobun, React and a custom code editor. One window holds all your projects. Each thread belongs to a project and is a workspace of its own, with its files, search, changes, tabs, terminals, draft and provider session.

![W Code Bun in the native Windows WebView2 window](docs/images/desktop.png)

## Run

Use Bun and Git. The first Electrobun build downloads the pinned Hutch toolchain and projects its SDK into `.hutch`. The desktop build was tested with Bun 1.4.3, Electrobun 2.0.8 and WebView2 on Windows x64.

```powershell
bun install --frozen-lockfile
bun run start
```

The app opens with the projects you added before, and its window where you closed it. Pass a folder to add it and start there, for example `bun run start "C:\code\orbit"`. `bun run build` puts a Windows development build in `build/dev-win-x64/WCodeBun-dev`. Keep its `bin` and `Resources` directories together.

For browser development, `bun run web` starts the same workbench with a loopback-only host and separate storage. It takes the same optional folder. Open the private URL printed in your terminal. Anyone who obtains that URL can run commands as your user. Use one browser tab at a time. This mode is for local use.

## First start

A new profile opens on a setup page. It shows whether Codex, Claude Code and Antigravity are installed and signed in, and adds your first project. **Set up** runs the agent's own installer and goes on to its sign-in, with the output, links and a field for a code on the page. The command it runs is shown first, so you can also run it in a terminal yourself. The page checks again when you come back. One agent is enough, and you can start without any. A profile you already used never opens on it. Find it again under **Settings → About → Welcome page**.

## Languages

The setup page and Settings are shown in the language of your system: English, German, Spanish, French, Japanese, Korean, Polish, Portuguese, Russian, Swedish or Chinese. **Settings → General → Language** picks another one. The rest of the workbench is still in English.

## Alerts

**Settings → General → Notifications** turns on system alerts and sounds for threads that finish, fail or need you while W Code is in the background. One sound means done, the other means a thread needs you. On Windows the taskbar button counts the threads with news until you are back. Both sounds can also play while you use W Code, and **In-app notifications** shows a notice with **Open thread** then.

## Updates

A released copy looks for a new version every hour, downloads it and tells you. It installs when you choose **Restart now** or start the app the next time, and never while an agent works. **Settings → About** shows the state, checks at once and turns the automatic download off. This repository names no update server, so a copy you build yourself does not look for updates.

## Managed computers

An administrator can set defaults, lock settings, choose the agents that run, cap their permission mode and turn off W Connect or updates for every user of a computer. [Managed policy](docs/managed-policy.md) has the format and the places it is read from.

## Projects and threads

A project is a folder. Add one with **File → Add Project…** (**Ctrl+O**) and take one off the list with **File → Remove Project…**. Removing a project leaves its files on disk and keeps its threads, which return when you add the folder again.

**Add Project…** offers four sources:

- **New project** starts a Git repository from a name, in the `projects` folder of the app's data folder. It can also create a private GitHub repository for it.
- **Local folder** browses the folders on disk. Type or paste a path, press **Tab** to complete a name, and press **Enter** to add the folder. A folder that does not exist yet is created. On desktop the footer also opens the system's folder dialog.
- **Git URL** clones a repository into a folder you choose, with your own Git credentials. You can close the dialog while it clones.
- **GitHub repository** looks up `owner/repo` first. It needs the GitHub CLI, signed in.

You can also type a path straight into the first view.

Every thread belongs to one project and works in that project's folder. The sidebar lists the threads of all projects and each row names its project. Selecting a thread switches the whole workbench to it: Explorer, Search, Source Control, Pull Requests, Issues, the status bar, the terminal and the agent. Each thread keeps its own editor groups and tabs, terminals, search query and results, and open diff. Terminals keep running while you work in another thread. Agents in different projects can run at the same time, and a restore or rewind only waits for turns in its own project.

The project button in the title bar names the projects whose threads the sidebar lists. Pick one to switch to its latest open thread, or to a new thread if it has none. Shift+click and Shift+Enter add or drop a project, and **All projects** lists everything. The branch beside the button is always the one of the selected thread. If you drop that thread's project, no thread is selected and no branch is shown.

With no thread selected, the chat is ready for a new one, which joins the sidebar when you start typing. The heading of an empty thread names its project. Pick another one there, or add one, and your unsent message moves along. **or start without a project** keeps the thread out of your projects. Such threads are listed as **No project**, and each works in a folder of its own inside `scratch` in the app's data folder. **Turn into Project** in the menu of the thread makes a project of that folder.

The bar on the left holds **Threads**, **Pull Requests** and **Issues** of that project. **Threads** goes back to the workbench, and folds the sidebar when you are already there.

The **Projects** button beside the sidebar search opens the same list and sets the same filter, but keeps the selected thread open. The filter is kept across restarts. **File → Remove Project…** takes a project off the list.

**Ctrl+N** starts a thread in the project of the selected thread. **File → New Thread in…** picks the project. **New Thread** in the sidebar starts one in the filtered project. With several projects and no single one filtered, it asks for the project, and Shift+click starts one in the project of the selected thread. The sidebar lists a new thread once it holds a draft or a message. Until then, starting a thread in that project returns to it. Until then it does not count as selected either: Explorer, Search and Source Control are out of reach and no branch is shown. **Manage Worktrees** in the status bar opens a Git worktree of the project as the workspace of a thread of that project.

**Go → Switch Thread…** lists threads by your last visit. To switch without the list, give **Recent threads: next** and **Recent threads: previous** shortcuts under **Settings → Hotkeys**, such as **Ctrl+Tab**. A tap goes back to the thread you were in before. Hold **Ctrl** to see the list, press **Tab** to move, and let go to open. **Escape** cancels.

In the thread list **Up** and **Down** move, **Left** and **Right** fold a group and **F2** renames the thread. **Mark thread read or unread** has no shortcut until you give it one.

Below the message box of a new thread you choose where it works: in the current checkout, or in a new worktree with a branch of its own, and from which branch that starts. The worktree is made when you send the first message, and a small model names its branch after the message. **Settings → Threads → Workspace** makes a new worktree the default, for every project or only one. How branches are named is under **Settings → Worktrees**.

**File → Import Conversations…** lists what you started in Claude Code or Codex outside W Code, by folder. An imported conversation becomes a thread of that folder's project, which is added when it is not listed yet. Your first message copies the saved session with its full history and continues in the copy, so the original stays as it was. The import only reads `~/.claude` and `~/.codex`. Command output is left out, and a very long conversation shows its first message and the latest ones.

Press **Ctrl+J** to open the [integrated terminal](docs/terminal.md). It starts in the folder of the selected thread. The agent's permission mode does not restrict your terminal commands. Actions can be shared with everyone who opens the project in a [w.json](docs/project-config.md).

Press **Ctrl+Shift+J** to open web pages in the [built-in browser](docs/browser.md). You can hand an element to the agent, and the agent can use the page under the thread's permission mode.

## Work with agents

W Code Bun runs Codex and Claude Code, and Antigravity, Kiro, fx, OpenCode and Grok Build once you turn them on. **Settings → Providers** installs their CLIs, signs in to them and updates them, where the CLI has a command for it. It shows the exact command and where it comes from, and runs it only when you click it. An update waits until no thread of that provider runs. A CLI you installed and signed in to yourself works as it is. OpenCode shows its sign-in as a menu, so run `opencode auth login` in a terminal. The editor works without any provider. Your provider determines which models and reasoning levels you can use. Sending prompts uses your provider account and may incur costs.

- **Settings → Providers** turns a provider off, names another program for it, and adds launch arguments and environment variables. **Add account…** gives Codex or Claude Code a second sign-in with its own limits and its own entry in the model picker. A thread stays with its account until you pick another one, which starts a new provider session. **Models…** hides models you do not use from the pickers, and adds models that the CLI of Codex or Claude Code knows but does not list, under a name you choose.
- **Add account…** with the provider **ACP agent** adds any agent that speaks the [Agent Client Protocol](https://agentclientprotocol.com). Name its program and the arguments that start it in ACP mode, such as `opencode` and `acp`. Install it and sign in to it yourself first. Its own options, such as a mode, are below the reasoning levels in the model picker.
- **Find agents…** lists the [ACP Registry](https://agentclientprotocol.com/get-started/registry), the public list of such agents: Goose, Gemini CLI, Cursor, pi, Muse Code and more. **Add** downloads one into `~/.w-code-bun/agents` and adds it. These agents are made by others and run with your permissions, so look at one before you add it. **CLI…** beside an agent signs in to it, when the agent can open a sign-in by itself. One that wants a key takes it as an environment variable. When the registry has a newer version, the button says **Update…**. Agents that need Python's `uvx` are not listed.
- Pick a provider, model and reasoning level in the composer. The footer of the picker sets the speed where the model and your account have more than one: Fast mode for Claude and the service tiers of Codex. A faster speed costs more or uses up your limits sooner. **Ultracode** lets Claude plan the work as workflows of many agents, if your account has them. It needs Full access and uses up your limits much sooner. Opus 4.6 and Sonnet 4.6 also have a choice between a context window of 200K and 1M, which some plans charge for. In a new thread, Shift+click or Shift+Enter picks several models. Sending then starts a thread for each. In a Git project each one works in a worktree of its own, from the last commit of the checked out branch or of the one picked below the message box. Without Git they share the project folder. Enter sends and Shift+Enter inserts a newline. The paperclip attaches the active editor contents, including unsaved edits, as well as files, folders and secrets.
- Type **@** to mention a file, folder, thread, project or model, and **#** for a pull request or issue. A mentioned thread adds its conversation to the message and a project its folder. For pull requests and issues on GitHub the host adds the description and comments through `gh`. From other services the agent gets the title and the link. If that fails, the agent gets the link and the reason.
- The message box shows Markdown as it reads and the markers around the cursor. A sent message reads as Markdown too, with its line breaks kept and HTML shown as text. The agent gets the text exactly as typed. Select text in a reply and choose **Quote** to add it as a chip. Click the chip, there or in the sent message, to go back to the reply. **Shift+Enter** goes on with a list or quote and leaves it on an empty item, and **Tab** and **Shift+Tab** indent. Inside a code block **Enter** adds a line instead of sending. Its closing fence or two blank lines end it. `*`, `_`, `~` and `` ` `` typed over a selection go around it. Turn this off under **Settings → Chat → Rich text composer**.
- After a reply the empty message box suggests what to send next. **Tab** or **Right** puts it in, **Escape** drops it. Each suggestion is one short call to the text generation model on your account, with the end of the conversation. Turn it off under **Settings → Threads → Suggest next prompt**.
- **Ctrl+Enter** sends and opens the next thread in the sidebar, or a new one after the last. In a new thread it starts the work in the background and leaves you with another new thread. While a turn runs it queues the message instead of steering, or the other way round. If Ctrl+Enter is your key for sending, all of this takes **Ctrl+Shift+Enter**.
- The marks at the left edge of a conversation stand for your messages. Point at one for a preview and click it to go there. In a narrow conversation they show once the pointer is at the edge. **Previous turn** and **Next turn** have no shortcut until you give them one under **Settings → Hotkeys**. A thread you left in the middle opens there again, until the app restarts.
- **Up** in an empty message box brings back what you sent in this thread, one prompt at a time, and **Down** goes forward again. **Ctrl+S** in the message box puts the draft and its files into the stash, which all threads share and which holds 100 of them. In an empty box it takes the only one back or lists them. There **Enter** restores one and **Ctrl+Backspace** deletes it. Everywhere else **Ctrl+S** still saves the file.
- A message takes up to 100 files of any type and up to 2 GB each, chosen, dropped or pasted. PNG, JPEG, GIF and WebP images of up to 10 MB go to the model. HEIC photos are converted to JPEG, and AVIF and BMP images to WebP. Text of up to 32 KB goes into the message. The app copies everything else to `~/.w-code-bun/attachments` and gives the agent the path, and says so in the composer. A pasted text of 32 KB or more becomes a file too. **Ctrl+Shift+V** pastes it into the message instead. A copy is deleted a day after nothing refers to it any more. Click a file in the draft or in a sent message to open it large. The arrow keys go to the next one, and the header downloads it, or shows it in its folder in the desktop app. The pencil there draws on a picture before it is sent, with a pen, arrows, text and an eraser. Files need no text to be sent. A message sent while files are still being attached goes out once they are ready, unless you edit it or press Esc.
- **Move to Project…** in the menu of an idle thread continues it, with its side chats, in another project. Files stay where they are. The provider starts a new session there and gets the conversation as text. Messages sent before the move can no longer be rewound.
- **Attach folder…** gives the agent the folder's path. A folder dropped on the message box opens the same choice, because the page is not told where the folder is. Claude may then use the folder for the rest of the thread, with the thread's permissions. Turn history does not record changes there, so they cannot be restored.
- **Attach secret…** saves a value to a private file under `~/.w-code-bun/secrets` for 24 hours. The message and the saved thread hold only its name and the file's path. Pasting a single known API key offers the same. The agent is told not to print the value. If it does so anyway, the conversation shows •••• in its place while the file exists. Values under 8 characters and altered copies, such as an encoded one, are not recognized.
- An agent that needs a password, key or code asks for it in a private card with **request_secret**. **Save securely** puts each value in such a file and gives the agent only the path. **Decline** tells it to go on without.
- Every field for a secret also takes a 1Password reference such as `op://vault/item/field`: the attach dialog, an agent's card, and the headers, variables and client secret of an MCP server. W Code Bun reads the value with the [1Password CLI](https://developer.1password.com/docs/cli/), `op`, which has to be installed and connected to the 1Password app. An MCP server keeps only the reference. After changing its value in 1Password, save the server again or restart. With several accounts, pick one under **Settings → General → 1Password account**.
- **SnapShots** put a picture of any window, with its name and the text it shows, into your draft. Turn them on under **Settings → SnapShots** in the Windows desktop app, then press both Shift keys in any app, or **Alt+Shift+S** to drag a rectangle. Click the SnapShot in the composer to see everything that goes along. Nothing is sent before the message is.
- **Devices** in the right rail shows an Android emulator or phone beside the thread. Click, drag, scroll and type on it, change its settings under **Tools**, or attach its screen to your draft. It needs the Android SDK's `adb`, and `emulator` to start emulators. W Code installs neither. iOS simulators need a Mac with Xcode and can be seen and set up there, but not touched. Agents get no access unless you allow it under **Settings → Devices**.
- **Permissions** in the composer (**Ctrl+Shift+A**) sets how much a thread may do without asking. New threads start in **Full access**. Change that under **Settings → Threads → Permissions**, per device or per project. A change in a thread applies from its next message, and the agent keeps its session. Use trusted projects and review diffs, since provider CLIs control enforcement and the threads of a project share its working tree.

  | Mode                  | Claude                                                                                  | Codex                                                                                             |
  | --------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
  | **Supervised**        | Asks before each edit and before commands that change anything. Read-only commands run. | Asks before each edit and before commands that change anything. Commands Codex knows as safe run. |
  | **Auto-accept edits** | Edits and file commands such as `rm` and `mv` run. Asks before other commands.          | Edits and commands run inside the workspace sandbox. Asks before anything beyond it.              |
  | **Auto**              | Claude's own reviewer approves routine actions. The rest ask.                           | Works in the workspace sandbox. Codex's reviewer decides what may leave it.                       |
  | **Full access**       | Edits and commands run without asking.                                                  | No sandbox and no prompts.                                                                        |

- Antigravity, fx and Grok Build have **Supervised**, **Auto** and **Full access**, and Kiro and OpenCode have **Supervised** and **Full access**. W Code Bun sets the agent's own mode before each message, sends nothing when the agent does not confirm it, and stops the turn when the agent leaves it. Grok Build gets the mode on its command line instead, where nothing can confirm it. Their own hooks and allow rules still apply in every mode. For OpenCode, W Code Bun adds an agent to its configuration that asks before every edit, command and fetch and starts no subagents. Your own agents and rules for OpenCode do not count in Supervised, only what you always allowed while using it. An **ACP agent** you added decides by itself what it asks about, and nothing holds it to Supervised.
- Codex and Claude Code bring their own setup: web search and fetch, subagents, skills, slash commands, your settings and your MCP servers. In every mode but **Full access** some of it stays off, because it runs programs without asking. For Claude that is hooks, `/goal` and the MCP servers of a project's `.mcp.json`. The settings, skills, commands and agents in a project's `.claude` folder also stay off when its settings hold more than permissions, hooks and a few harmless keys. For Codex it is hooks, plugins, apps and `notify`. Allow rules saved in Claude Code do not count there. Codex applies its saved allow rules in every mode, so W Code shows them once per start and asks.
- Type `/` at the start of a message for the agent's own commands and skills, such as `/compact` and `/goal`. A command sent while a turn runs waits for its end. `/clear` starts a fresh session in the same thread: the messages stay on screen, and the agent does not see them.
- The ring below the composer shows how full the model's context window is, as the agent last reported it.
- **Compact** appears next to the model once Claude's cache of a thread with 200,000 tokens or more has expired, after about an hour with a subscription and five minutes with an API key. Your next message then runs `/compact` first and follows when that is done. Click it to switch to **Keep**, which sends the message with the full history. Turn the offer off under **Settings → Providers → Advanced → Compact idle threads**.
- Closing the window asks first while an agent or a program in a terminal is running. With **Terminal close confirmation** off it asks only for agents.
- A thread that was working when the app closed or crashed goes on when you open the app again. One that waited for your approval or answer stays stopped. A thread that a usage limit stops is snoozed until the limit resets, and then goes on while the app is open. The notice above the composer cancels either one. Turn them off for every thread with **Resume after usage limits** and **Snooze until limits reset** in **Settings → Maintenance**. **Continue threads after restarts** is on the same page.
- Threads saved by an earlier version keep no more access than they had. Read-only threads become Supervised. Workspace-write threads become Auto-accept edits with Codex and Supervised with Claude.
- Agents can use W Code itself. Ask one to start a thread, write to another thread, look through your threads, add or rename a project, or read and open GitHub issues and pull requests. A thread an agent started has a robot icon in the sidebar, and a message an agent sent names the thread it came from. In **Supervised** and **Auto-accept edits** you approve every change, with Codex too. In **Auto** you approve what leaves W Code or the thread's own folder, such as a pull request. No agent can start or reach a thread that may do more than its own.
- Agents can take a pull request all the way: edit it, answer and resolve review comments, review, read the logs of failed checks, run them again and merge. A merge needs the commit the agent read, and in a stack it says first what else would merge. An agent can link pull requests to its thread and watch one, so it ends its turn instead of waiting for checks. A pull request it opens with `gh pr create` links itself. Check logs and reruns need GitHub Actions.
- Agents can also look after threads: rename, pin, settle, snooze, archive and group them, change their model, wait for one or stop it. An agent can move its own thread to a new worktree. That happens when its turn ends, as does settling itself.
- Agents can make, change, run and delete scheduled tasks, such as "check the builds every weekday at 9". A task's runs never get a wider mode than the thread that made it, and an agent leaves tasks with a wider mode alone. Webhooks and workflows are made in Settings only.
- An agent can put a message in the thread before its turn ends, such as a draft it is about to ask about. It stays in full, outside the folded work. An agent can also link issues to its thread and read your MCP servers and the settings of its project. It sees the names of variables and headers, never their values, and changes neither.
- An agent can also hand tasks to other agents, wait for their results or stop them. Each task is a thread of its own, shown below its parent in the sidebar. **Subagents** above the message box lists them with their state and time, opens or stops one, and also shows the agents Claude Code and Codex start by themselves, with their latest steps and result. **Open timeline** shows all that such an agent was asked and did, while it works and later. You cannot write to it, only to the thread's own agent. When a delegated thread needs your approval, you can answer in the parent's chat. A result that comes after the parent's turn ended starts a new turn there. This also works across a restart of the app: unfinished tasks go on, and their results still come back. Stopping the parent stops its tasks. A task can go to any account and agent you set up, also an ACP agent you added. W Code cannot hold an added agent to a permission mode, so you approve that hand-over in every mode but **Full access**.
- Commands Claude Code and Codex leave running, such as a dev server or a long build, go on after the turn. They show above the message box with their time and output, and **Stop** ends one. When one ends, the agent gets a turn to read the result. It can also keep its turn open until a command ends, or until you did what it waits for. A message you steer into a turn that hangs in a command moves that command to the background. Stopping or settling the thread and closing W Code end them all.
- **Settings → MCP servers** gives both agents further tools. **Sign in** opens the server's own page in your browser and needs no token from you. A server that takes only clients you registered yourself, such as Google's, wants the client's ID under **Client registration**. **Found in your agents** lists the servers in the settings of Claude Code and Codex. **Add…** copies one, and asks again for keys written there. SSE and WebSocket servers are not listed.
- **Settings → Skills** hides single skills from both agents, for all projects or for one. Its files stay as they are. A skill of a plugin can be hidden by its exact name.
- When a tool asks for permission, **Approve** allows that request once, **Decline** refuses it, and **Cancel** refuses it and stops the agent. **Always allow this session** also answers the same request later in the thread, until W Code closes or the thread's permissions change. The card says what that covers: a command only as it stands there, a tool of an MCP server every time, and in Supervised every edit in the folder except to hidden files. W Code's own tools also have **Always allow in this project**, which counts for all threads of the project. **Settings → MCP servers → Tools you always allow** takes it back. Your unsent draft returns when the request clears.
- When the agent asks questions, they replace the composer one at a time. Click an option or press its number, **1** to **9**, or type an answer of your own. In the answer box the number needs **Alt**, **Enter** goes on and **Shift+Enter** starts a new line. The paperclip or a paste adds files to an answer. **Back** returns to an earlier question, **Submit answers** sends them all and **Skip** declines. Options can show a preview, such as a layout or code. The questions and your answers stay in the timeline. Reloading the window reconnects to the question if the host is still running.
- W Code hides the stop control during a question. Here **Stop agent** stays in the header. Claude receives a string per question, with multiple choices joined by a comma and space and attached files as paths. This adapter requires each answer and offers custom text. It does not interpret W Code’s optional answers, preselection, minimum selection counts or custom-answer restrictions.
- **Tasks** above the message box shows how far the agent is with its own list and the step it works on. Open it for the whole list. It belongs to the latest turn, and an agent that makes no list shows none.
- An edit in the timeline shows how many lines it added and removed. Once the turn is over, select it to see the file's changes in **Turn history**, which needs a Git repository.
- The goal you set in Codex with `/goal` stands above the message box with its state. **Resume** goes on with one that stopped, and **Clear** drops it.
- Expand a command to read its input. While it runs, that also shows what it prints, in the terminal's colors and at its end until you scroll up. Claude Code tells nothing about a command in its first seconds. For an ended command, hover over it or focus it with the keyboard and select **Show command output**. Of a long output the last 64 KB are kept.
- Pick a model of another agent or account to hand the thread over. The new agent gets the conversation as text, and a line in the timeline marks the handoff. A long one is shortened to about 16,000 tokens: the first request, the latest messages and the end of what commands printed stay. The agent is told what is missing and how to read it. Reasoning and attached files are not handed over. If you switch back before you send anything, the thread keeps its session.
- Code in a reply has the editor's colors and names its file when the agent gave one. **Run in terminal** on a one-line command starts it in a new terminal of the thread, on Windows in PowerShell or Git Bash to match the block.
- Click a file in a reply to open it, at its line if it names one. Right-click for **Open diff**, **Reveal in File Explorer** (**Download** in a browser), **Copy path** and **Copy relative path**. A file outside the project opens read-only.
- Sound and video that a reply shows like an image play in it. The name below opens the file. One from the web loads only when you press play. `<details>` sections fold.
- Fork to branch the conversation. The new session gets the earlier conversation the same way. **Copy reply into parent draft** brings a child response back for review before you send it.
- Threads in the sidebar show their branch, terminals, subagents, issues and pull request. Choose what is shown and where under **Settings → General → Thread rows**. **Project order** and **Project grouping** there sort the projects and join the folders of one repository.
- Drop files on a thread in the sidebar to attach them there. With **Project Folders** on, drag a thread onto a project to move it. Press **Settle** and drag over other threads to settle them all. **Escape** stops it.
- When a project's folder was moved or renamed, its threads show **Workspace folder missing**. **Change project folder** points the project to the new place and keeps its threads and settings. **Settings → Projects** has the same button.
- **Copy Link** in a thread's menu copies a `w-code:` link that opens the thread on this computer. **Copy Other** has its ID, branch and folder.
- **Add to Group…** in a thread's menu keeps threads with a shared goal together in the sidebar, also from several projects. You can also drag a thread onto a group or out of it. A group's own menu starts a thread in it, changes its name and icon, and pins, snoozes, settles or ungroups its threads. A fork joins the group of its thread. If the thread has none, both join a new one.
- **Snooze** hides a thread until a time. Besides the times from **Settings → Threads → Snooze options** it offers **Custom…** for a date or a duration, and **Indefinitely**, which lasts until you wake the thread. Sending a message wakes it too.
- **Pop Out into Window** in a thread's menu shows its conversation in a window of its own, in the desktop app. Its files, changes and terminals stay in the main window. **Bring back here** or closing the window returns it, and running agents keep running. These windows close with the main window.
- **Copy prompt link** on a message you sent copies a `w-code:` link that opens W Code with that prompt in the composer. A link can also name a GitHub repository and a model, and never sends by itself. See [prompt links](docs/prompt-links.md).
- The pencil beside a queued message puts it into the message box with its files. The queue waits until you save or cancel, and then your draft comes back.
- Stop cancels the running provider process. Pin, rename, settle or restore a thread from its actions menu.
- Hover over a message you sent and choose **Rewind Conversation** to remove that turn and every later turn. **Edit from Here** does the same and returns the message with its attachments to your draft. Finish or stop a running turn first. From the keyboard, run **Rewind, Fork or Start a Side Chat** in Commands, choose the action and then the message or reply. It offers **Edit from Here**, **Rewind Conversation**, **Fork from Response**, **Ask in a Side Chat** and, in a fork, **Open Parent**.
- Type `/side` or `/btw` and a question to ask it beside the thread, or use the side chat button in the chat header. The side chat starts with what the thread knows, in the same folder and with the same model and permissions. The thread keeps running and does not see it. **Add to chat** attaches the side chat to the thread's next message. Side chats stay in that button's menu and are deleted with their thread.
- **Rewind and Restore Files** also returns the files those turns recorded to their earlier contents. If one of them was edited since, nothing is restored or rewound. **Rewind and Keep Files** still works then. If a restore fails partway, or the app closes after the files were restored and before the conversation was rewound, the conversation stays as it was. Undo the restored files in **Turn history**. W Code restores files only in an isolated worktree.
- After a rewind, Claude resumes its session at the last kept reply, and Codex takes the removed turns out of its session. Otherwise the session is dropped, and the next request carries the kept conversation as text. That happens with other agents, with Claude when the last kept turn was stopped or failed, and when that turn ran in another session or an older build. The confirmation says which of the two will happen. External actions and separate provider memory are not undone.

Use **Turn history** in Commands or **Review turn** on a completed reply to see the files a turn changed in the diff pane, with the same tree, layouts and line comments as your other changes. The list beside the turn shows one of its edits at a time, also while the turn runs. **Activity** below lists what the agent did. Stop retains a review of tracked and unignored text edits within [snapshot limits](docs/architecture.md). A reload reconnects to an active job while its host is still running.

Choose **Restore file** or **Restore all files** to review which files will be replaced, recreated or removed. After restoring one file, **Restore remaining files** skips the files you already restored, even if you have edited them since. The host checks each file against disk before applying changes. Undo remains available after reopening. If a later edit blocks **Undo all restores**, you can still undo unchanged files individually. Restore covers recorded text only and leaves the conversation as it is. A rewound turn stays in **Turn history**, marked rewound. It offers **Undo restore** for the files its rewind returned and no new restore.

If a restore was interrupted, the file is marked **Interrupted** in **Turn history**. Choose **Resume restore** to finish it. If the file already matches, **Update history** includes it in Undo without writing to disk. If you reverted it yourself, choose **Forget attempt** to keep it out of Undo. Files that already matched before the restore began are skipped automatically.

History, checkpoints, settings, extensions and unsaved recovery buffers are stored in SQLite under `~/.w-code-bun`. These files contain plaintext project data. The desktop app runs once per profile. A second start says so and exits. The same goes for `bun run web`, which keeps its own database. If a save conflicts, compare the editor text with the current disk version before choosing which to keep. Search Commands for **Open unsaved file** to find buffers across threads. Recovery is debounced, so save important edits before quitting. The editor opens UTF-8 text up to 1 MiB.

Images, PDFs, audio, video and fonts open as previews. For Markdown, CSV, HTML and SVG files and Jupyter notebooks, **Show Preview** in the tab bar switches between the source and the preview, and **Open Preview to the Side** in More Editor Actions shows both. The preview of an HTML file runs the scripts in it, [closed off from the workbench](docs/architecture.md#previews).

**Settings → Maintenance** shows how much space this data takes and clears the parts that can go: usage read from CLI logs, unused database space, the diagnostics log, secrets added to messages and leftover temporary files. It names what will be deleted and asks first. To report a problem, use **Copy report** or **Save report** there. The report lists versions, processes and recent errors without prompts, file contents, paths or tokens.

Editor Find remembers Match case, Match whole word, Use Regular Expression and Preserve Case across projects. Each split keeps its own options until you switch files. When you return from Issues or Pull Requests, both splits keep their queries. The active split reloads the saved options and clears Find in Selection. The other split keeps its scope if the file is unchanged. Find and Replace text clears on reload.

In Source Control, open a working file to compare its changes. Full-file previews start at the first change. Use **Auto**, **Stacked** or **Split** to choose the layout. **Wrap split lines** affects the current comparison. If the file is also open in the editor, its wrap choice can survive switching previews while that buffer remains open.

In the editor or a single-file Git preview, click the position in the status bar or press **Ctrl+G**. Enter a line number or a position such as `12:3`, `12,3` or `12#3`. Full files clamp to the nearest valid line. Use `-1` for the last line or `::10` for the tenth character position. Staged and partial previews can only navigate to modified-side lines included in the patch.

Go to Line previews the destination as you type. Press **Escape** to restore the prior view or **Enter** to move there.

For files with mixed line endings, the editor and full working previews use CRLF when more than half of the line breaks contain a carriage return. Otherwise they use LF. Character offsets and selection counts follow that convention. Opening a file leaves its bytes intact. Saving an edit normalizes the line endings, and undoing back to the original text restores the original mix in the buffer.

In a single-file Git preview, use **Ctrl+Left/Right** to move by word or **Page Up/Down** to move by page. Hold **Shift** to select text on the modified side. The footer shows the selected character count. **Ctrl+C** copies the selected text from loaded rows only. A partial preview skips omitted context, so open the source file to copy a continuous range across missing lines.

Git previews are read-only. **Ctrl+S** is blocked while a preview is open. Close the preview to return to the source selection and save any edits. For a single text file, the footer shows indentation from the staged version or the working file being compared. Working files also show their encoding and line endings.

**Ctrl+Shift+P** finds commands, threads, projects, settings and themes. A thread is found by its title, branch, pull request, issue, project or the text of its messages. A match in a message shows the text around it, and opening it jumps to that place. Start with `>` for commands only, and put words in double quotes to find them exactly as written. The sidebar search shows matches in messages the same way.

The Explorer nests related files, such as `bun.lock` under `package.json`. Click the arrow to see them. **Settings → General** holds the patterns, which work like those of VS Code. Right-click one or more selected files and choose **New group** to show them together. A group is sorted by name among the files, and one named like a file, such as `setup.ts`, gets that file's icon. Groups only change the list, not the files on disk. Both apply to every project: a group holds the same paths in each of them.

Search covers the folder of the selected thread. It includes unsaved text from files open in any thread of that folder when the file is readable and under the 1 MiB limit. Unsaved matches are computed in the workbench. Use the arrow keys to select a result and Enter to reveal the match. Filters accept comma-separated globs, such as `src/**/*.{ts,tsx}, docs`. By default Search honors `.gitignore` and `.ignore` and skips common dependency and build folders. Results are limited to 500 matching lines, 100 per file and 10,000 occurrences. Narrow a truncated search before replacing all.

Replace previews edits and supports regular expression captures such as `$1`. Click a highlight or use the arrow keys to select a match, then choose **Replace occurrence**. On lines with multiple matches, the counter cycles through them. File and project actions ask for confirmation.

For files with unsaved edits, Replace updates the editor buffer. Use Undo in each affected file to reverse the replacement, or save to write it to disk. If the text changes while you review a preview, check the new matches and try again. For clean files, Replace checks the disk version and writes directly. A late save failure can leave earlier writes on disk. A mixed replacement tries to roll those writes back if their versions still match.

| Shortcut                | Action                                                        |
| ----------------------- | ------------------------------------------------------------- |
| Ctrl+Shift+P / Ctrl+P   | Commands, threads, projects and settings / go to file         |
| Ctrl+N                  | New thread                                                    |
| Ctrl+B                  | Toggle thread list                                            |
| Ctrl+Shift+E / F / X    | Explorer / search / extensions                                |
| Ctrl+[ / Ctrl+]         | Back / forward through threads, issues and pull requests      |
| Ctrl+Shift+T            | Reopen the last closed file or browser tab                    |
| F6 / Shift+F6           | Next / previous area of the window                            |
| Ctrl+Alt+Shift+B        | Maximize or restore the side panel                            |
| Ctrl+Alt+N              | New thread without a project                                  |
| Escape                  | Stop the agent from an empty message box                      |
| Ctrl+Shift+, / .        | Lower / raise the effort                                      |
| Ctrl+Alt+A              | Change the theme, with Shift the appearance                   |
| Ctrl+Alt+H              | Show or hide files and folders whose name starts with a dot   |
| Ctrl+Shift+H            | Replace in files                                              |
| Ctrl+S                  | Save                                                          |
| Ctrl+G / F / H          | Go to line and optional column / find / replace in the editor |
| Ctrl+\                  | Split the editor to the right                                 |
| Ctrl+1 through Ctrl+9   | Focus an editor group                                         |
| Ctrl+Space              | Suggestions                                                   |
| Ctrl+Shift+Space        | Parameter help                                                |
| Ctrl+K then Ctrl+I / F8 | Type information / next problem                               |
| F12 or Ctrl+click / F2  | Go to definition / rename                                     |
| Ctrl+. / Shift+Alt+F    | Quick fixes / format the file                                 |
| Ctrl+/                  | Toggle comments                                               |
| Ctrl+M                  | Toggle whether Tab indents or moves keyboard focus            |

**Settings → Hotkeys** lists every command, including cut, copy, paste and undo. Click a shortcut to record a new one, or add a second key for pairs such as **Ctrl+K Ctrl+I**. A command can have several shortcuts, each with a when clause such as `editorTextFocus && !terminalOpen`. When two commands share a shortcut and both apply, the one you changed last runs. Changes apply to all projects or to one project.

Select text in the editor, open Find or Replace and press **Alt+L** to limit matches to that selection. Press **Alt+P** in Replace to preserve case, or **Alt+R** to toggle regular expressions. Regex replacements accept numbered and named captures and the case directives `\u`, `\l`, `\U` and `\L`. The status bar shows the indentation detected when you opened the file. It stays fixed as you edit.

**Source Control** lists **Changes** and **Unversioned Files**. Check the files that go into the next commit, or a group's box for all of its files. The boxes stage files in Git's index. A dash means that only a part is staged, and checking it stages the rest. Click a file to see its changes, or double-click to open it.

**Changes** in the same panel shows everything the checkout adds to another branch since the two parted, with uncommitted and new files. It starts with the default branch of the remote, or a local main, and **Against** picks another one. **Commits** lists the latest 100 commits. Select one to see its diff and files. A merge is compared with its first parent. Neither view can stage anything.

Click a line number in any of these diffs to comment on that line, and Shift+click another to cover more. **Comment on Line** does it for the line of the caret. **Add to Message** puts the comment in the composer as an attachment, so several can go out together. The agent gets the file, the lines, the code they hold and what you wrote. The review of a turn does not take comments yet.

A project folder can hold several Git repositories and does not have to be one itself. Source Control then shows one at a time, and the list above it picks which. W Code finds repositories one folder down, and one more inside folders that are not repositories, such as `packages`. Submodules count, linked worktrees do not, and links are not followed. **Settings → Projects** lists what it found, and `ignoreRepositories` in [w.json](docs/project-config.md) leaves some out. The status bar, Explorer colors, worktrees, Pull Requests and Issues still follow the project's own folder. A pull request created from another repository opens on GitHub and is not linked to the thread.

When the project's own folder is a repository too, a new worktree can take the others along. The list next to the branch under the message box picks which. Each gets a worktree on the thread's branch at its usual place, so the agent can change all of them and your own checkouts stay as they are. A project folder without Git has no worktrees yet.

The title bar shows the current branch and how far it is behind or ahead of its remote. Click it for the branch menu, which searches branches and actions and lists recent, local and remote branches and tags in folders. Click a branch to check it out, start a new branch from it, merge it, rename it or delete it. Point at a branch and click the star to keep it at the top. **Update Project** fetches and merges the tracked branch. A merge with conflicts is undone, so finish that one in a terminal.

Uncommitted changes come along to another branch, and Git refuses a checkout that would overwrite them. Save open files first, and wait for agents working in the folder.

To stage single lines, open a modified text file and check the added and removed lines you want to stage. Shift-click selects a range, including changes in separate hunks of the same file. For a replacement, select both the removed and added lines. **Stage Selected Lines** changes the Git index and leaves the working file untouched. To unstage lines, point at the file in the list and choose **Show Staged Part**. Save unsaved editor changes first.

**Commit** makes a local commit, and **Commit & Push** in the menu beside it also sends the branch to `origin`. **Create PR** pushes the branch and opens a pull request, as a draft if you like. For GitHub it needs the GitHub CLI, signed in. From the base branch it asks for a new branch name first. Pushes never force. **Generate text** writes the title and description from your commits and follows the repository's pull request template. Text you typed stays, and files whose names suggest secrets are not sent. **Settings → Source control & issues** takes instructions of your own.

**Filters** in **Pull Requests** narrows the list by author, label, drafts, reviews and checks. With **Projects → All projects** it is one list of every project's repository. A project without a list is named below it with the reason. Services other than GitHub cannot filter by reviews and checks. A thread you start from a pull request belongs to the pull request's project.

Open a pull request in **Pull Requests** to finish it there. The merge button offers the methods the repository allows, joins the merge queue where there is one, and turns on auto-merge when something is still missing. The menu beside it closes the pull request or makes it a draft. Merging and closing ask first. When GitHub refuses, its reason is shown.

**Check out** opens the pull request on this computer. **In a separate worktree** gives it a folder and a thread of its own, or takes you back to the ones it has. **In this repository** switches the branch you are working in. In the branch menu, type **#** and the number, or paste the address. Your commits and changes stay: a branch you already have only moves forward, and Git refuses a switch that would overwrite an edit. A pull request from a fork gets a branch such as `pr-12/their-branch`, and setup actions do not run there by themselves. W Code cannot push to a fork.

**Update branch** appears when the base branch has newer commits. It merges them in, and the menu beside it rebases instead. For code from a fork or a bot whose workflows wait, **Approve workflows** lets them run on the commit you see. After a merge the **⋯** menu can revert the changes in a new pull request and delete the branch on GitHub. The branch stays when it has newer commits or another pull request is based on it. On your own pull request from a fork the menu also decides whether maintainers may push to it. In **Timeline** you can react to comments, edit and delete your own, and close or reopen with a comment.

Descriptions and comments on pull requests and issues show images, tables, code and tasks like replies in the chat. Ticking a task changes the text on the service, in the description and in your own comments. Images from other sites load from their own address. An image uploaded to a private GitHub repository loads through `gh`.

A pull request that belongs to a stack on GitHub shows its layer, in the list too, and the menu there opens the others. **Merge stack** merges it with every open one below it. **Rebase stack…** puts each branch on top of the one below it and replaces the branches on GitHub, unless someone pushed in the meantime. Your checkout stays as it is. The rebased commits are not signed. To build a stack, create a pull request into the branch of another one: **Stack on** is already checked in the dialog. For one that is open, choose **Stack on** in the **⋯** menu.

Comment under **Timeline**, and reply to or resolve conversations there or next to their lines under **Code**. **Code** has the same layouts, file tree and buttons as other diffs, and on GitHub it can show one commit alone. Click a line number to comment on that line, and Shift-click another one to cover the lines between them. Comments are written on the whole change, not on a single commit. Line comments wait on this computer until you choose **Review**, add a summary and a verdict, and submit them together. Text you have not sent survives a reload. Check **Viewed** to fold a file you are done with. The mark is kept on GitHub, and the file opens again as **Changed** when a push touches it.

The pencil beside the title edits the title and the description. It does not overwrite a text that someone changed on GitHub in the meantime. The **+** buttons under **Summary** ask for a review and set labels and assignees. Each click on an entry sets or removes it at once.

**Fix** next to a failing check, a conversation or a review writes the task for an agent, and **Resolve conflicts** does the same for a branch that no longer merges. **Manage in Thread** can hand over all findings at once. The task goes into the message of the selected thread when that thread is linked to the pull request, and into a new thread otherwise. Nothing runs until you send it. **Add to chat** puts a comment, a conversation or lines of the diff with your words into the message of the selected thread.

**Guide** leads you through a pull request in steps: what each one changes, the lines that matter, and what needs your judgment. **Write guide** sends the description and the diff to the provider that writes titles and commit messages, without files whose names suggest secrets, and uses your account. The model sees only that text, not the rest of the repository. **Settings → Source control & issues** can give guides a model of their own and instructions on what to show first or skip. A guide is kept on this computer. After new commits it still shows the code it was written for until you rewrite it.

**Watch** continues the selected thread when checks fail or pass, someone else comments or reviews, the branch gets a conflict, or the pull request is merged or closed. While the app is open it looks every two minutes and sends the agent one message with everything that is new, on your provider account. The agent works with the thread's own permissions. Watching ends when you stop it above the composer, stop the agent, or settle or archive the thread, and after ten messages in a row that brought only comments.

**Pull Requests** and **Issues** follow the `origin` of the project. Besides GitHub that can be GitLab, Bitbucket, Azure DevOps, Forgejo or Gitea, GitCafe, TanStack Source or Cursor Origin. Sign in under **Settings → Source control & issues**, for your own server with its address. Cursor Origin uses its CLI, signed in with `origin auth login`. Bitbucket and Cursor Origin have no issues. **Issues** can also show a Linear team or a Jira project, whatever the origin is, or **All projects** in one list. A project that cannot be read is named below that list with the reason. Pull requests on GitLab, Bitbucket, Azure DevOps, Forgejo and Gitea can be merged, reviewed, commented on, edited and closed here, as far as the service and your account allow. On the other services, open the pull request there to change it.

For a GitHub Enterprise server, sign in with `gh auth login --hostname github.example.com` and it works like github.com. If `gh` has several accounts on one server, pick the one to use under **Settings → Source control & issues**. Pull requests and issues then act as that account. Git keeps its own sign-in for fetch and push, and `gh` in a terminal keeps its active account.

In **Issues** you can open an issue, comment, edit its title and description, close and reopen it, and set labels and assignees, on every service above. Linear, Jira and Azure DevOps offer the states of their own workflow. In a Jira service desk a comment is an internal note unless you choose **Reply to customer**. Text someone else changed since you opened the issue is not overwritten, and a Jira or Azure DevOps description with formatting that Markdown lacks, such as tables or pictures, can only be edited there. Azure DevOps keeps a description you edit here as Markdown.

A diff of several files has buttons in its header to fold all files, hide test files and show the files as a tree. Click a file in the tree to go to it.

Working diffs hide leading and trailing whitespace changes and line ending changes, like W Code. Shown lines can still be staged one by one. A hunk that hides an edit, or that W Code shows with other lines than Git, shows a hint instead of its hunk button, and **Show Raw Changes** stages it whole.

The status bar shows the line and column in a single-file diff when the modified line is available. Click the modified text to change that position. Staging a hunk keeps the current viewport in place for full-context working tree previews. Staged previews omit the working file’s encoding, line endings and indentation because the index can differ from disk. Close the preview to see the source editor’s position again.

Right-click a tab to close it, the others, those to its right, the saved ones or all of them, or to pin it, split it or copy its path. Pinned tabs only close one by one. More Editor Actions joins split groups. Each thread remembers its groups, tabs, active file, selection and scroll position. Edits and undo history are shared across views of the same file. Undo history lasts until the last tab for the file closes or the app reloads.

## Automate

An agent in a terminal, such as Claude Code or Codex, can start, read and message threads [once you let it in](docs/remote-access.md#let-agents-in-a-terminal-use-w-code). Scripts do the same with [`w-code thread`](docs/command-line.md#threads-from-scripts).

**Settings → Scheduled tasks** runs a prompt in a project on a schedule, while W Code is open. Each run starts a new thread, or continues one thread you choose, after the turn and queued prompts it is working on. Runs missed while the app is closed are not made up.

A task can work in the project folder or in a **new worktree** from a branch you choose, where the project's setup actions run first. One thread can also start a fresh session for each run. A **gate script** is a command that decides whether a run on the schedule starts: only exit code 0 lets it.

With **On webhook**, a program on this computer starts the task by sending a POST request to its private URL. Save the task and open it again to copy the URL. The prompt can use the request, for example `{{body.title}}`, and filters such as `body.action` is `opened` ignore the others. A duplicate key such as `{{headers.x-github-delivery}}` keeps a repeated request from starting a second run, and a signing secret rejects requests its sender did not sign. Set how many runs an hour are allowed. The inbox button lists the latest requests with what became of each. The text comes from outside, so give such a task no more access than it needs.

**On new issues** and **On new pull requests** start a run for each one that is opened in the project from then on. W Code looks once a minute while it is open. The prompt can use `{{body.title}}`, `{{body.text}}` and the other fields the dialog lists, and a filter such as `body.author` is `kim` leaves out the rest.

**Settings → Workflows** runs up to 10 steps, one after the other or some of them together, by hand or on any of these schedules. Each step has its own agent, permission mode and thread, and can use what an earlier step answered with `{{previous}}` or `{{steps.1}}`. A step can also ask you a question, and the next one gets your answer. What waits for you stands at the top of the page, and W Code tells you when something does. The page shows each run with its steps and results, and can pause, resume or stop it. A step that fails can be tried again up to three times. After that the run pauses until you resume or end it. A run goes on after W Code restarts.

## Extend the app

Choose **View → Extensions** from the application menu or press **Ctrl+Shift+X** to install, run and uninstall the four bundled extensions. To add your own agent command, use **Import JSON** and choose [the example manifest](examples/explain.json). Imported commands put a prompt into the composer. Inspect it before sending. The store is local, with no executable third-party plugins or remote marketplace.

### Custom frontends

Run your own version of the workbench in your everyday window, or watch an agent's UI edits live. A custom frontend works on your projects and threads with your permissions, and so does every later edit of it. Only use code you trust.

1. In the checkout you are editing, run `bun install`, then `bun run dev:web`. It serves the workbench with hot reload and prints its address, such as `http://127.0.0.1:5873`.
2. In the desktop app, choose **View → Use Custom Frontend…**. Pick a running server or enter its address, then choose **Trust and Use**.

React and CSS edits appear without a page reload, so drafts stay. An edit outside a component can reload the page. A stylesheet you edited applies after all others until the next reload. If the server stops, the window keeps its page and loads it again once the same checkout's server is back. If another checkout takes over the address, the app asks again.

You can also enter the full path of a build folder with an `index.html`, such as the `dist` folder of `bun run build:web --watch` or [examples/frontend](examples/frontend). The window reloads after each build. The scripts must be files of that folder, since the host blocks inline and remote ones.

Agents and terminals keep running through all of this and the choice is remembered. Use a checkout that matches your app, because an incompatible frontend works on the same saved threads.

On Windows, a page that draws no window controls within ten seconds, such as a blank one, gets the system's title bar and a native menu, so **View → Restore Bundled Frontend** still works. If the server or folder is missing when the app starts, the bundled workbench opens. Deleting `custom-frontend.json` in `~/.w-code-bun` also forgets the choice.

To keep a frontend apart from your threads, choose **Settings → General → Separate frontend window**. It opens on the project of the selected thread and keeps its own project list, threads and settings.

[Remote access](docs/remote-access.md) · [Phone app](docs/mobile.md) · [Command line and background service](docs/command-line.md) · [Architecture and protocol](docs/architecture.md) · [Screenshot comparison](docs/verification.md) · [Sources and notices](NOTICE.md)

## Verify

```powershell
bunx --bun playwright install chromium
bun run verify
bun run screenshots
```

Verification type-checks the code, runs the test suite, builds the desktop app and exercises the workbench with two local provider simulators. The Windows screenshot script starts a disposable project and captures browser and native views. It requires WebView2. No live model calls are made by these scripts.
