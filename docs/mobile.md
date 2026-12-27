# Phone app

Read and steer the agents on your computer from an iPhone or an Android phone. The app in `apps/mobile` is a client of [remote access](remote-access.md): files, agents and terminals stay on the computer.

**Nobody has built it for a real phone yet.** Its logic is tested against a real host, its screens are checked in a browser, and its code compiles for both systems. The camera, the photo and file pickers, swiping with a finger, secure storage, system alerts and local network rules have not run on a device.

The About page uses the store links supplied at web build time in `WCB_APP_STORE_URL` and `WCB_GOOGLE_PLAY_URL`. Until a link is configured, its button opens a setup guide and QR code. On an available Tailscale network the code opens the pairing page. A separate pairing code is required.

## Use it

1. On the computer, open **W Connect → Sharing & access**, allow a network or set up a relay, and choose **Pair a device**.
2. In the app, choose **Scan the code**, or type the address and the code. The app shows the computer's name and whether the connection is encrypted before it signs in.

You can pair several computers. The list shows the threads of all of them, and the name at the top limits it to one.

**Search threads** looks at titles, projects, pull requests, issues and everything that was written in the threads. A match in a conversation opens at that message.

Swipe a thread to the left to settle or snooze it. A swipe over most of the row settles it at once. A long press also offers **Pin**, **Rename** and **Archive**. Each of them can be undone for six seconds. The app cannot delete a thread.

A thread takes messages, approvals, answers and **Stop**. A message sent while the agent works joins the turn or waits for its end, like in the workbench. **New thread** asks for the computer, project, agent, model, reasoning and permissions. **Menu → Changes** shows what is not committed in the thread's folder, and **Menu → Files** opens its files, with a search by name and by text. Both are read-only.

**+** attaches photos, a new photo or files. They are copied to the computer, up to 100 files of 2 GB each, and short text files go into the message. Photos become JPEG, since agents cannot read the format iPhones save them in. The computer removes copies that no message uses after a day. On Android 9 and older **Take a photo** does not work, because it would need access to all files.

**Menu** in the list opens **Pull requests** and **Issues** of a project, which the name at the top switches. They use the sign-in the computer has for the project's service. A pull request can be read with its checks, conversations and diffs, reviewed, commented on by line, and merged, closed or reopened where the account may do that. The app asks before it merges or closes. Issues can be read and created. They can be commented on and moved once the computer's version of W Code can write to them. **New thread about this** starts a thread that is linked to the pull request or issue.

**Menu → Scheduled tasks** makes, changes, pauses, runs and stops the tasks of a computer, and opens the threads their runs made. Webhook addresses and the steps of a workflow can only be changed on the computer. **Menu → Usage** shows what is left of each account's limits, uses a banked reset after asking, and counts tokens by agent, model and project.

**Menu → Terminal** in a thread starts a shell in the thread's folder, or opens one that runs already. A shell shows on one screen at a time, so opening it on the phone takes it from the computer's window, which can take it back. It runs on when the phone leaves, until **End** stops it. A shell the phone started also ends when the phone is revoked. The row above the keyboard has the keys phones lack, and **Ctrl** applies to the next key. **Menu → Select text** copies output.

**Menu → Browser** in a thread shows the pages the thread has open in the computer's [built-in browser](browser.md), and its dev servers. It is only there when the computer opens its browser to paired devices, which this version of W Code does not do yet. The pages run on the computer and get the phone's size. Taps, scrolling, typing, lists and messages of a page work, and an agent's questions about a page can be answered. Recording, picking elements and sign-ins stay on the computer.

The app has no settings of the computer. A secret an agent asks for has to be typed on the computer.

## Encryption

| Way | Encrypted |
| --- | --- |
| Tailscale | Yes |
| Relay | Yes, from the phone to the computer |
| `https://` address | Yes |
| Local network | **No.** The app warns before it pairs and keeps saying **Not encrypted** |

Someone who records an unencrypted connection can take the phone's session, and with it run commands on the computer. The app refuses plain HTTP to any address outside private networks and the tailnet.

Android cannot limit plain HTTP to private addresses, so the build allows it and the app enforces the rule itself. iOS allows it for the local network only. Apple does not say whether that covers a computer reached by its IP address, or a tailnet address. If an iPhone refuses to connect, use Tailscale HTTPS or a relay.

## Alerts

An alert says that an agent finished, failed or needs an answer. Both sides are off until you turn them on:

1. In the app: **Settings → Alerts**, for each computer.
2. On the computer: **W Connect → Sharing & access → Phone alerts**. **On** sends "An agent finished." and nothing else about it. **With names** adds the thread title and the project name. Neither sends prompts, replies or file names.

A tap opens the thread. An alert has no buttons, so approving something always means opening the app first and seeing what is asked.

Alerts go from the computer to Expo, and from there to Apple or Google. They see the text, a random computer id and a random thread id.

## Lose a phone

Choose **Revoke** next to it on the computer, under **Sharing & access**. It is out at once and gets no more alerts. The app drops what it shows and deletes the session the next time it is told.

The session is in the phone's secure storage, only readable while the phone is unlocked and left out of backups. On an iPhone it can outlive deleting the app, so choose **Remove from this phone** first.

## Build it

Run `bun install` in the repository root first. The app is not part of the desktop build.

```sh
cd apps/mobile
bun run check
bun run test
bun run web
```

`bun run web` makes a browser version for checking the screens. It keeps the session in the browser tab, so do not use it for anything else.

A build for a phone needs Xcode on a Mac, or Android Studio. Run `bunx expo prebuild` and then `bunx expo run:ios` or `bunx expo run:android`. Expo Go cannot receive alerts on Android.

### Accounts and keys for alerts

Pairing and everything else works without these. Set `WCB_MOBILE_ID` to an app id of your own, such as `com.example.wcode`, for every build.

| What | For | Where it goes |
| --- | --- | --- |
| Expo account with a project | Both | The project's id in `EAS_PROJECT_ID` at build time |
| Paid Apple Developer account, the app id with Push Notifications, and an APNs key (`.p8`) | iPhone | The key goes to the Expo project, with `eas credentials` |
| Firebase project with an Android app of the same id | Android | The path of its `google-services.json` in `GOOGLE_SERVICES_JSON` at build time |
| Service account key for FCM V1 | Android | The Expo project, with `eas credentials` |

Keep **Enhanced Security for Push Notifications** off in the Expo project. It asks for an access token that W Code does not send. Without it, someone who learns a phone's push address can send alerts to it, but cannot do anything else.

Never commit these files. `apps/mobile/.gitignore` leaves out the usual ones.

## Verify

`bun test src` in `apps/mobile` pairs with a real host that has a fake agent, over loopback and over a real relay. It covers lost connections, a restarted host, two screens on one thread, two computers at once, attached files, revoking, and what an alert holds.

After `bun run build:web` in the root and `bun run web` in `apps/mobile`, `bun apps/mobile/scripts/checks/mobile.ts` uses the app in a phone-sized browser from pairing to revoking, with a fake push service. `mobile-pages.ts` next to it does the same for the pages under **Menu**, with a GitHub in memory, and `mobile-terminal.ts` for the terminal with a real shell. `mobile-browser.ts` uses the real built-in browser, which the check opens to the phone in the host's place. Everything stays on this computer.
