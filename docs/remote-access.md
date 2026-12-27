# Remote access

Use W Code on this computer from a browser on another one, or from a phone. Everything still runs here: files, terminals and agents. It is off until you turn it on.

**Standard access lets the paired device run commands as you on this computer.** Read-only clients can still read files, conversations and diagnostic information. Only pair devices you trust.

## Sharing & access in Settings

Open **Settings → Sharing & access**. If several environments are saved, choose one to manage it or use **All environments** to compare your permissions and change shared settings. Network addresses, Tailscale and the relay are configured on the host itself.

1. Enable **Network access** or set up **W Connect** with your own relay.
2. Select **Create link**. Give the client an optional name and choose **Read only**, **Standard** or individual permissions. Standard includes managing other clients. Existing pairings keep their original workbench access.
3. Scan the QR code or copy the link. The code works once for five minutes. Only the settings page that created it can display it again while it stays open. Select an unused link in **Clients** to revoke it.
4. If **Require approval for new devices** is on, compare the last four characters of the code and approve the request within two minutes. Denying a request spends the code.

Select a client to inspect its access or revoke it. **Sign out all other clients** ends the other sessions you can manage in the selected environments. Unused pairing links have their own **Revoke** button.

For a local MCP client, choose **Use in another app (MCP)** and follow the instructions for that app. You can also pair from the W Connect panel as described below.

## Pair a device

1. Open **W Connect → Sharing & access**. Under **Other devices**, pick who may reach this computer:
   - **Tailscale**: your own tailnet, encrypted. Both devices need Tailscale. This is the better choice.
   - **Local network**: your home or office network, and your tailnet. The local network connection is plain HTTP, so someone on that network could read it. Use it only where you trust everyone.
2. Choose **Pair a device**. Scan the QR code with the other device, or open the address there and type the code. A code works once and for five minutes.
3. Name the device and choose **Pair**.

If the address does not open, the firewall of this computer probably blocks it. Windows asks once, the first time W Code listens on the network. W Code never changes firewall rules.

**Tailscale HTTPS** gives this computer an `https://` address on your tailnet through Tailscale Serve. Choose an unused Serve port in Settings. The default is 443. Your tailnet needs MagicDNS and HTTPS certificates.

## Use it

A device shows the same projects, threads and settings, and changes show up on both sides at once. The selected thread, open tabs and unsent drafts stay with each device. A turn keeps running when you close the device.

Folder pickers and other native dialogs only open on this computer. Type the path instead.

A phone can use its browser, or the [phone app](mobile.md), which also gets alerts.

## Remove a device

Choose **Revoke** next to it. Its page closes at once, terminals end, and it needs a new code to come back. On the device itself, choose **W Connect → Sign out**. A device that is not used for 30 days is removed.

Revoke does not undo what a device did. If someone you do not trust had access, check this computer too.

## Use another machine

**W Connect → Environments → Add a machine** connects this W Code to one on another computer. The machine opens in a window of its own and shows its own projects, threads and agent sign-ins.

- **Pairing link**: for a machine this one reaches over the network. Get the link there, from **Pair a device** or `w-code pair`.
- **SSH address**: `user@host`, `host:port` or a name from your SSH config, for Linux and macOS. Signing in has to work without a prompt, so connect once in a terminal to check the host key and add your key to the SSH agent. W Code reads no keys and asks for no passwords.
- **WSL**: each distribution on this computer has a **Connect** button.

Over SSH and WSL the other side needs [Bun](https://bun.sh) 1.4 or newer. W Code copies itself to `~/.w-code-bun/runtime` there and starts, without opening anything to the network. It keeps running after you disconnect, so agents finish their work. Stop it there with `sh ~/.w-code-bun/runtime/<version>/run stop`. After an update of W Code here, the new version is copied over and is used once the old one there has stopped. Old versions stay in that folder until you delete them.

Agents are found through the `PATH` of your login shell on the other side. If `codex` or `claude` is missing there, set `PATH` in `~/.profile` or `~/.zprofile` rather than `~/.bashrc`.

If WSL connects but does not open, check that `localhostForwarding` is not turned off in `.wslconfig`.

## Open a dev server on another machine

A dev server on another machine listens on that machine's `localhost`. Two ways lead there, and both are off until **Dev servers** is on at that machine, under **W Connect → Sharing & access**. Without a window there, run `w-code network dev-servers on`. For SSH and WSL, this computer offers **Turn on there**.

- **In the machine's window**: the [built-in browser](browser.md) runs on that machine and shows its pages here. Links to `localhost` in a conversation open in it. The machine needs Microsoft Edge, Google Chrome or Chromium.
- **As a port of this computer**: under **W Connect → Environments**, choose **Dev servers** next to the machine, then **Forward**, or type a port. `localhost` here then leads to that port there, for your browser, a debugger or a database client. The number stays the same unless something here already uses it. Forwarding ends when you stop it, disconnect the machine or close W Code.

**Preview tunnel** in Settings controls the same feature. Clients with preview access can reach local ports, including databases without a password. A forwarded port is open to every program and user on this computer, as a local dev server is.

## Use a relay

A relay connects two computers when neither can reach the other, for example at home and at work. It passes on encrypted data. It can see which addresses connect and when, and it cannot read or change what they send. W Code has no public relay, so you run your own:

1. On a machine both sides can reach, run `w-code relay`. It listens on `127.0.0.1:4790` and prints its access key. Put a reverse proxy with HTTPS and WebSocket support in front of it, or use `--host` to listen on the network itself.
2. On the computer you want to reach, open **W Connect → Sharing & access**, choose **Set up…** next to **Relay** and enter the relay's address and access key. This needs no open port and no firewall rule.
3. Choose **Pair a device** there, copy the link with the relay's address, and paste it under **Add a machine** on the other computer.

Paired browsers cannot use a relay, because the page they would load has to come from the computer itself. [Guests](#share-one-thread-with-a-guest) can. **Turn off** ends every connection through it.

The access key only lets computers register at the relay. Someone who has it can use your relay, and still cannot get into a computer without a pairing code. Limit connections per address in the proxy if the relay is on the internet: W Code's relay caps how many each computer gets, not who takes them.

### Hold webhooks while offline

On a compatible relay, turn on **Hold webhooks while offline** to use the relay addresses shown in scheduled tasks. Update your webhook sender to use the new address. Local addresses continue to work directly.

**The relay can read webhook URLs, headers and bodies.** Use a relay you trust. Webhooks are separate from the encrypted device connections. The relay accepts up to 100 pending requests per host, each up to 256 KiB. It keeps requests in memory for up to 24 hours and forwards them when the host returns. A relay restart discards the queue. An HTTP 202 response confirms receipt by the relay. The task may still fail or receive a retry after a disconnect.

## Move a thread to another machine

Choose **Move to another machine…** from a thread's menu and pick the machine. It needs the same Git project open there, and the thread must not be running.

The conversation goes along with commits that machine lacks, staged and unstaged changes and new files. They land in a new worktree on a new branch, so nothing that is checked out there changes. If the branch name is taken, the new one ends in `-moved`. Hooks do not run.

These stay here: ignored files, files whose names suggest keys or passwords, unsent drafts and queued messages. W Code lists the changed files it held back. Commits travel whole, with whatever is in them. The agent over there starts a new session and reads the conversation so far. Files in Git LFS arrive as pointers, so push them here and run `git lfs pull` there. A move carries up to 20 MB, so push a larger branch first and pull it there.

A folder without Git sends its conversation only, to **No project**.

The thread here becomes read-only once the other machine has it. **Continue here** opens it again, and the two then go separate ways.

## Share one thread with a guest

Choose **Share with a guest…** from a thread's menu and send the link to one person. It needs network access, Tailscale HTTPS or a relay to be on. Without a relay, the guest has to be on a network that reaches this computer. Guests cannot come in through the W Connect account.

With a relay, the dialog also shows a link that works from any network. The relay needs an address that starts with `https` and a W Code that has the page for guests, so update W Code there if the link is missing. What the guest reads and sends stays encrypted between their browser and this computer. The page that decrypts it comes from the relay's server, though. Whoever controls that server could change the page and then read this one thread, or ask for things in the guest's name. They still get nothing else of this computer, and nothing runs until you send it. Use the relay link only with a relay you trust.

- The link opens in one browser, once. It ends after an hour, a day or a week, when you choose **Stop sharing**, when you make a new link for the thread, and when the thread is archived or deleted.
- The guest reads the messages and what the agent writes, as it is written. They do not get files, commands, tool output, error texts, drafts, queued messages or other threads. Anything you or the agent wrote into the conversation is visible, so look through it first.
- With **Allow messages** the guest can ask for up to three things at a time. Each waits over your composer. **Put in composer** adds it to your draft, and nothing runs until you send it. The agent then works with the thread's own permissions, so read the message as you would a stranger's.
- With **Allow files** as well, up to four files and 10 MB can come with a message, pasted pictures included. They wait on this computer, next to the message, with a preview of pictures. **Put in composer** attaches them to your draft. Dismissing the message or ending the link deletes them.

**W Connect → Sharing & access** lists every guest link.

## Let agents in a terminal use W Code

An agent that runs outside the app, such as Claude Code or Codex in a terminal, can read your threads and work with them over MCP. This is off until you turn it on, and only works for agents on this computer.

1. Under **W Connect → Sharing & access → Outside agents**, turn on **Use W Code from other agents (MCP)**.
2. Copy the commands for your agent and run them in a terminal. They add W Code and start the sign-in, which opens a page in your browser.
3. W Code asks what the agent may do. Allow it only if you just started the sign-in and both show the same code.

- **Read only** lets it list projects, threads and models, read threads and wait for them.
- With any other mode it can also start, message and stop threads. None of the threads it starts or writes to can run with more than the mode you pick. It can answer a question a thread asks, but approvals and secrets are only answered in W Code.

An agent reads every project and thread, also with **Read only**, so do not let one in that you would not show them to. The sign-in lasts 30 days. **Revoke** ends it at once, and the threads it started go on. At most eight turns that agents and scripts started run at once.

## Verify

`bun test packages/remote apps/server/src/threads/sync.test.ts` covers wrong, expired and reused codes, guessing, revoked sessions, foreign origins, DNS rebinding, the sign-in of outside agents and two pages on one host. After `bun run build:web`, `bun apps/web/scripts/checks/remote/remote.ts` pairs a second browser and uses one thread from both, `bun apps/web/scripts/checks/remote/machines.ts` adds and opens another machine, `bun apps/web/scripts/checks/threads/move-thread.ts` moves a thread with changed files between two hosts, and `bun apps/web/scripts/checks/remote/guests.ts` shares a thread with a second browser, directly and through a relay. `bun apps/web/scripts/checks/remote/dev-servers.ts` forwards a port and opens a dev server in the machine's browser. `bun apps/web/scripts/checks/remote/outside-agents.ts` signs in an MCP client and lets it start a thread. Nobody has signed in with the real Claude Code or Codex yet. `bun apps/web/scripts/checks/remote/relay.ts` pairs and uses a machine through a relay. `bun test packages/workspace/src/pack.test.ts` covers what a move sends and refuses. All stay on loopback and use fakes for Tailscale, SSH and WSL. The SSH and WSL tests run the real scripts in a local shell. Nobody has run them against a real SSH server or WSL yet, or the relay on a public server.
