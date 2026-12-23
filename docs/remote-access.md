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

## Verify

`bun test packages/remote packages/host/sync.test.ts` covers wrong, expired and reused codes, guessing, revoked sessions, foreign origins, DNS rebinding and two pages on one host. After `bun run build:web`, `bun scripts/remote.ts` pairs a second browser and uses one thread from both. Both stay on loopback and use a fake Tailscale.
