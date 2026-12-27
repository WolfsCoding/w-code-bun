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

## Sign in

**Sign in to W Connect** is at the bottom of the settings sidebar and on the **Account** page of the W Connect panel. It opens Clerk's sign-in form, which also offers sign-up. After sign-in, the button shows only your profile image. Select it to see your name and email address, **Manage account**, or **Sign out**. The menu footer reads **Secured by Clerk**. The session survives a restart.

**Manage account** opens Clerk's profile dialog. **Profile** shows your name, picture, email addresses and connected accounts. **Security** shows sign-in settings and active devices. **Mobile clients** lists app versions, last updates and notification preferences. **W Connect** shows registered environments, machine requests and tunnel usage. **Mobile clients** and **W Connect** are read-only.

Select **View in account** beside registered environments or mobile clients to open that page directly. **Refresh** reloads the listings for the current session.

The account is the same one W Code uses: the public Clerk instance `clerk.connect.poyixq.app` and the relay `relay.poyixq.app`. Both are fixed in `packages/connect/src/clerk.ts`. The app holds no secret key.

### How it works

Clerk never runs in the workbench document. The host starts a second loopback server on its own random port, the account server, which serves one small page (`apps/web/src/pages/account`). The workbench shows that page in a frame inside a dialog. The frame is a different origin, so the page cannot reach the workbench, its bridge or its storage, and the workbench only receives three messages from it: signed in or out, its height, and close.

Clerk refuses API calls from a loopback origin, so the page sends every Clerk request to the account server, which forwards it in Clerk's native mode: no cookies, no `Origin`, and the client token in the `Authorization` header. The account server only forwards `/v1/` paths on the Clerk origin. Its API needs a per-process capability that only the frame URL carries.

The Clerk client token stays on the host. It is stored in the operating system's credential store through `Bun.secrets` (Windows Credential Manager, macOS Keychain, libsecret), one entry per profile directory, together with the session ID, name, email and picture URL. Nothing about the account is written to SQLite or to page storage. W Code keeps the same token in VS Code's SecretStorage.

### Email, GitHub, Google and Discord

Email sign-in works everywhere. The GitHub, Google and Discord buttons need a return trip through the system browser, and the Clerk instance only returns to `w-code://w-code.wc-threads/clerk-callback`.

On Windows the app owns `w-code:` links. Each start, and each browser sign-in, registers the scheme for the current user under `HKCU\Software\Classes\w-code` and replaces whatever another app, such as W Code, left there. The registration stays when the app closes. `reg query HKCU\Software\Classes\w-code /s` shows it, and `reg delete HKCU\Software\Classes\w-code /f` removes it until the next start.

Windows starts a small forwarder (`apps/web/src/pages/account/callback.js`) for every `w-code:` link, whether or not the app is running. It runs in its own folder, so Bun loads no `bunfig.toml`, `tsconfig.json` or `.env` from the folder a link was opened in. It accepts the sign-in's return address with Clerk's own parameters, [prompt links](prompt-links.md), and links to a thread (`w-code://thread/<id>`), which only select it. While a sign-in waits, the app keeps its account server's port in `connect-callback` in the profile directory, and the forwarder posts the link there. A return link while no sign-in waits, and any other link, is dropped.

After registering, the app asks Windows which command a `w-code:` link runs. A default app chosen for the scheme in Windows (`UserChoice`) outranks the registration, and the app never edits that choice. In that case, and on macOS and Linux, the three buttons are hidden and the form says to use your email address.

### What the account shows

The host asks Clerk for a relay token (JWT template `w-relay`), keeps it for at most 20 seconds, and reads environments, mobile clients and pending machine requests from the relay. Only the **W Connect** page requests the tunnel limit. The host passes only the numeric limit to the dialog. All relay requests go to the configured W Connect relay. A listing grants no access. If a listing fails, the page offers a retry and keeps the session.

**Sign out** ends the Clerk client, deletes the stored entry and drops the account data from the panel.

### Not available

Registering this computer with the W Connect relay, account changes from the panel, mobile registration and managed tunnels. To use W Code from another device, see [Remote access](remote-access.md), which needs no account. Registration needs a device key in the credential store, an authenticated local W runtime, and the relay's link challenge and proof-of-possession token exchange. There is no device-code sign-in, so a computer where Windows sends `w-code:` links elsewhere has email only.

A custom host can supply its own account through `startHost`'s `connect.account`: a `reader()` that returns a session-bound, read-only `RelayReader`, and optionally `signIn` and `signOut`. Without `signIn` the button is not shown.

## Verify

Run `bun run check` and `bun test packages/connect`. The tests run the account server against a fake Clerk and a fake relay.

With Playwright Chromium installed, run `bun run build:web`, then:

- `bun apps/web/scripts/checks/remote/connect-demo.ts` drives linking and the account page with synthetic data. It serves the built workbench in memory, launches no server and touches no account.
- `bun apps/web/scripts/checks/remote/connect-signin.ts` loads the real Clerk form from the network inside the app, then checks the signed-in UI, restart and sign-out with a made-up session against a fake Clerk and relay. It types no credentials.
- `WCB_VERIFY_BUILD=1 bun run build`, then `WCB_VERIFY_BUILD=1 bun apps/web/scripts/checks/remote/connect-signin.ts --native` does the same in the WebView2 window with a temporary profile and the real credential store. It removes its entry when done. A run with `WCB_VERIFY=1` never registers `w-code:`, so it shows email only.
- `bun apps/web/scripts/checks/remote/connect-callback.ts` checks, on Windows, that a free scheme and one another app registered both become the app's, that Windows hands a waiting sign-in its link, and that every other link is dropped. It uses made-up schemes, never `w-code:`, and removes them.

Screenshots go to `artifacts/connect`. None of these perform a real sign-in.

The layout and local interactions adapt W Code's desktop `settingsPages/connections.ts`, `access.ts`, `remotePage.css` and `threadSettingsDialog.css`. The descriptor and account projections follow W Code's `remoteProtocol.ts`, `wcConnectDiscovery.ts`, `wcConnectPages.ts` and T3's environment contracts. The sign-in follows W Code's `wcClerk.ts`, `wcConnectAuth.ts` and `desktopClerk.ts`. See the [Code - OSS](../licenses/code-oss.txt) and [T3](../licenses/t3code.txt) notices.
