# Built-in browser

Use the globe in the rail or **Ctrl+Shift+J** to open web pages beside a thread's conversation. Each thread has its own tabs, and they come back after a restart. The start page lists the dev servers that run on this computer and the pages opened last in any thread, which you can forget one by one. The browser needs Microsoft Edge, Google Chrome or Chromium installed.

| Action                         | Windows                              |
| ------------------------------ | ------------------------------------ |
| Show or hide                   | Ctrl+Shift+J                         |
| New tab, close tab             | Ctrl+T, Ctrl+W                       |
| Address                        | Ctrl+L                               |
| Reload, without the cache      | Ctrl+R or F5, Ctrl+Shift+R           |
| Back, forward                  | Alt+Left, Alt+Right                  |
| Find on page                   | Ctrl+F                               |
| Next, previous match           | Enter, Shift+Enter                   |
| Zoom in, zoom out, actual size | Ctrl++, Ctrl+-, Ctrl+0 or Ctrl+wheel |

**Settings → Open links in** chooses where links of the conversation open. Ctrl-click uses the other place. **Settings → General → Built-in browser** has the search engine for words in the address field, and the page size, zoom and appearance a new tab starts with. A search page of your own needs `%s` where the words go.

The buttons beside the address mark up the page for the agent, add a picture of it to the message, record a video, set the page size, set light or dark, and show the console. A recording ends when you stop it or show another tab. It is an MP4 where the window can write one and a WebM otherwise, and is kept in `browser-recordings` in the profile folder.

Two buttons at the top right move the page elsewhere. **Float over the chat** shows it small over the conversation, where you can drag it, resize it at its lower corners and still use it. The page keeps the size it had in the panel. **Open in its own window** is in the desktop app. What you mark up there goes into the message in the main window.

## Marking up a page

| Tool                                                                     | Key |
| ------------------------------------------------------------------------ | --- |
| Select an element, or more with Shift                                    | V   |
| Mark a region. If it has buttons, links or text in it, they are selected | R   |
| Draw                                                                     | D   |
| Remove a mark                                                            | E   |

Say what should change and press **Enter**. The message gets your comment, a picture with the marks, and each element's selector and size, with its source file when the page's framework names it. **Styles** tries out fonts, colors, sizes and spacing on the selected elements. The agent gets the values before and after, and the page goes back to its own look. **Esc** leaves without attaching anything.

## Files

When a page asks for a file, the panel shows a bar with **Choose a file…**. Only you can answer it, never an agent. The page gets a copy of what you choose. It cannot ask for a whole folder.

What a page sends waits in the panel. **Save as…** asks where it goes, and the X discards it. Until then it lies in `browser-downloads` in the profile folder under a random name without an ending. The app never opens or runs it, and empties that folder when it starts and closes. A thread holds up to 20 of them, of up to 2 GB each.

## Agents

An agent can open, read, click, type, wait and take pictures in its thread's tabs. It can also record a video of the tab you see, in the panel or floating, and gets the path of the file. The red camera shows that it runs and ends it. The panel shows each step and the agent's pointer, and **Stop** takes the browser away until you give it back. Reading is always allowed. Acting follows the thread's permission mode:

| Mode                          | Acting on a page                                         |
| ----------------------------- | -------------------------------------------------------- |
| Full access                   | Allowed                                                  |
| Auto                          | Allowed on pages from this computer, asks for others     |
| Supervised, Auto-accept edits | Asks. **Always on this site** lasts until the app closes |
| Read-only                     | Refused                                                  |

`packages/browser/src/tools.ts` holds the tools as plain descriptions with a `call`, and `packages/host/src/agents/browserAgentTools.ts` gives them to the MCP server of each run. Everything a page says reaches the agent marked as data.

## Sign-ins

The browser has its own cookies, shared by all threads. The arrow beside **New tab** opens two other kinds of tabs:

- A **private tab** is not saved and not listed under recent pages. Private tabs share cookies that are only held in memory, and lose them with the last one.
- A tab in a **profile** has the cookies and storage of that profile, kept in `browser-profiles` in the profile folder. **Manage profiles…** adds, renames and removes them. Each open profile runs a browser of its own.

Windows a page opens stay in its profile. An agent can use every tab of its thread, whichever kind it is.

**Import sign-ins…** on the start page copies the cookies of sites you choose from a Firefox or Zen profile into the profile of the tab. The other browser has to be closed. Its file is read into memory, so it is neither changed nor copied to disk. Containers and private windows are left out. Chrome and Edge lock their cookies to themselves, and the app does not get around that. An imported site is open to agents as described above. **Remove all cookies** in the same dialog takes everything back.

## From another device

A paired device gets the browser once **Dev servers** is on, as [Remote access](remote-access.md#open-a-dev-server-on-another-machine) describes. The pages still run on this computer, so `localhost` is this computer there too. **Import sign-ins…** stays with the window here.

## What a page can reach

Pages are untrusted. The host starts the installed browser without a window, with its own profile folder and no debugging port, and controls it through inherited pipes. The workbench only gets pictures of the page over a socket that needs the window's token, and sends the pointer and keys back. So no page runs inside the app's window, near its token or Electrobun's bridge. Only `http` and `https` addresses open. Permissions such as camera, location and notifications are refused. Requests to the host from a page fail its Host, Origin and token checks.

Electrobun's own page views are not used. In version 2.0.8 on Windows they run with web security turned off, expose native objects to every page, and cannot be covered by menus and dialogs.

Find and the outline an agent reads leave out frames inside a page.

## Verification

Run `bun test packages/browser` for the real browser, including a hostile page. Run `bun run build:web` followed by `bun apps/workbench/scripts/checks/devices/browser.ts` for the whole panel in the workbench. Add `--sharp` for a scaled display, or `--native` for the desktop window after `bun run build` with `WCB_VERIFY_BUILD=1`. The `browser-*.ts` scripts beside it each check one feature. The system's own dialogs for choosing and saving files are not tested. Sign-ins are only tested with a made-up profile. macOS and Linux have not been verified.
