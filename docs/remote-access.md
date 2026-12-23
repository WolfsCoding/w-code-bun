# Remote access

Use W Code on this computer from a browser on another one, or from a phone. Everything still runs here: files, terminals and agents. It is off until you turn it on.

**Whoever pairs a device can run commands as you on this computer.** [Architecture](architecture.md#remote-access) has the rules in full.

## Pair a device

1. Open **W Connect → Sharing & access**. Under **Other devices**, pick who may reach this computer:
   - **Tailscale**: your own tailnet, encrypted. Both devices need Tailscale. This is the better choice.
   - **Local network**: your home or office network, and your tailnet. The local network connection is plain HTTP, so someone on that network could read it. Use it only where you trust everyone.
2. Choose **Pair a device**. Scan the QR code with the other device, or open the address there and type the code. A code works once and for five minutes.
3. Name the device and choose **Pair**.

If the address does not open, the firewall of this computer probably blocks it. Windows asks once, the first time W Code listens on the network. W Code never changes firewall rules.

**Tailscale HTTPS** gives this computer an `https://` address on your tailnet through Tailscale Serve. It takes over port 443 of Tailscale Serve, so leave it off if something else uses that port. Your tailnet needs MagicDNS and HTTPS certificates.

## Use it

A device shows the same projects, threads and settings, and changes show up on both sides at once. The selected thread, open tabs and unsent drafts stay with each device. A turn keeps running when you close the device.

Folder pickers and other native dialogs only open on this computer. Type the path instead.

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

## Move a thread to another machine

Choose **Move to another machine…** from a thread's menu and pick the machine. It needs the same Git project open there, and the thread must not be running.

The conversation goes along with commits that machine lacks, staged and unstaged changes and new files. They land in a new worktree on a new branch, so nothing that is checked out there changes. If the branch name is taken, the new one ends in `-moved`. Hooks do not run.

These stay here: ignored files, files whose names suggest keys or passwords, unsent drafts and queued messages. W Code lists the changed files it held back. Commits travel whole, with whatever is in them. The agent over there starts a new session and reads the conversation so far. Files in Git LFS arrive as pointers, so push them here and run `git lfs pull` there. A move carries up to 20 MB, so push a larger branch first and pull it there.

A folder without Git sends its conversation only, to **No project**.

The thread here becomes read-only once the other machine has it. **Continue here** opens it again, and the two then go separate ways.

## Share one thread with a guest

Choose **Share with a guest…** from a thread's menu and send the link to one person. It needs network access or Tailscale HTTPS to be on, and the guest has to be on a network that reaches this computer. Guests cannot come in through a relay or the W Connect account.

- The link opens in one browser, once. It ends after an hour, a day or a week, when you choose **Stop sharing**, when you make a new link for the thread, and when the thread is archived or deleted.
- The guest reads the messages and what the agent writes, as it is written. They do not get files, commands, tool output, error texts, drafts, queued messages or other threads. Anything you or the agent wrote into the conversation is visible, so look through it first.
- With **Allow messages** the guest can ask for up to three things at a time. Each waits over your composer. **Put in composer** adds it to your draft, and nothing runs until you send it. The agent then works with the thread's own permissions, so read the message as you would a stranger's.

**W Connect → Sharing & access** lists every guest link.

## Verify

`bun test packages/remote packages/host/sync.test.ts` covers wrong, expired and reused codes, guessing, revoked sessions, foreign origins, DNS rebinding and two pages on one host. After `bun run build:web`, `bun scripts/remote.ts` pairs a second browser and uses one thread from both, `bun scripts/machines.ts` adds and opens another machine, `bun scripts/move-thread.ts` moves a thread with changed files between two hosts, and `bun scripts/guests.ts` shares a thread with a second browser. `bun test packages/workspace/pack.test.ts` covers what a move sends and refuses. All stay on loopback and use fakes for Tailscale, SSH and WSL. The SSH and WSL tests run the real scripts in a local shell. Nobody has run them against a real SSH server or WSL yet.
