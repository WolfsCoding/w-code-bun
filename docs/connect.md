# W Connect

Open **W Connect** from the rail or with Ctrl+P. The panel lists runtime status and linked windows. Use **Expand W Connect** for the map. Find a machine and press Enter to inspect it. Drag the map to pan, or use the zoom and fit controls. Switch to **List** for per-machine actions.

## Link two desktop windows

1. Use two bundled workbench windows in the same Electrobun process. Under **Sharing & access** in the receiving window, give it a recognizable name and turn on **Discoverable on this desktop**.
2. In the other window, choose **Link an environment**, then **Request access**. Compare the six characters in both windows. Approve the matching request in the receiving window within two minutes.
3. The requester can now see the receiving window's active job count. The other window gets no reciprocal grant. The link carries no project paths, files, thread contents, account credentials or permission to run commands.
4. Pause the link on the requester, revoke it under **Authorized clients**, or turn off discovery to revoke all inbound links and pending requests. Closing either window ends access. Window names, approvals and discovery are session-only. Custom frontends and standalone browser hosts cannot join this directory.

## Check a runtime

The bundled desktop and browser hosts accept an optional comma-separated list of up to 16 existing loopback ports in `WCB_CONNECT_PORTS` (1024–65535). The default list is empty. Choose **Add environment** to check one. This feature opens no listener. It only requests public W Code or T3 Code protocol v2 descriptors from `127.0.0.1` on those ports, without credentials or redirects.

The workbench stores the public ID, service, label, address and pin/pause preferences in a separate SQLite table per workspace. Removing a port from the allowlist hides that route and stops checks. **Remove environment** deletes the saved entry. The open panel refreshes runtime state every 30 seconds. **Reconnect** checks the original service and environment ID. A changed identity needs review and removal before a replacement can be saved. A public descriptor establishes reachability only.

## Services and limits

The default build has no signed-in cloud account. A trusted host can supply a session-bound, read-only `RelayReader` via `startHost`'s `connect.account`. It must enforce authorization, timeouts and session invalidation. The UI shows projected registration, tunnel usage, machine request and mobile notification data. A listing grants no access. The demo supplies synthetic responses.

Full W Connect requires a configured identity provider (Clerk), trusted relay, secure device-key and session storage, device-bound grants, and an authenticated W runtime. Sign-in, account mutations, SSH, pairing links, remote thread execution, mobile registration, network exposure and managed tunnels are unavailable here. Tailscale HTTPS would also need Tailscale Serve and MagicDNS.

## Verify without opening a port

Run `bun test packages/connect`, `bun run check`, `bun run build:web`, then `bun scripts/connect-demo.ts` with Playwright Chromium installed. The demo intercepts browser requests, serves the built workbench in memory and drives two isolated pages against the same directory with in-memory SQLite. It writes screenshots to `artifacts/connect` or the supplied output directory. It does not launch a server, reach a real runtime or touch an account.

The layout and local interactions adapt W Code's desktop `settingsPages/connections.ts`, `access.ts`, `remotePage.css` and `threadSettingsDialog.css`. The descriptor and account projections follow W Code's `remoteProtocol.ts`, `wcConnectDiscovery.ts`, `wcConnectPages.ts` and T3's environment contracts. See the [Code - OSS](../licenses/code-oss.txt) and [T3](../licenses/t3code.txt) notices.
