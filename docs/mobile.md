# Phone app

Read and steer the agents on your computer from an iPhone or an Android phone. The app in `apps/mobile` is a client of [remote access](remote-access.md): files, agents and terminals stay on the computer.

**Nobody has built it for a real phone yet.** Its logic is tested against a real host, its screens are checked in a browser, and its code compiles for both systems. The camera, secure storage, system alerts and local network rules have not run on a device.

## Use it

1. On the computer, open **W Connect → Sharing & access**, allow a network or set up a relay, and choose **Pair a device**.
2. In the app, choose **Scan the code**, or type the address and the code. The app shows the computer's name and whether the connection is encrypted before it signs in.

You can pair several computers and switch between them with the name at the top. The app connects to one at a time.

A thread takes messages, approvals, answers and **Stop**. A message sent while the agent works joins the turn or waits for its end, like in the workbench. **New thread** asks for the project, agent, model, reasoning and permissions. **Changes** shows what is not committed in the thread's folder. It is read-only.

The app has no terminal, no file attachments and no settings of the computer. A secret an agent asks for has to be typed on the computer.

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

1. In the app: **Settings → Alerts**, for the computer that is open.
2. On the computer: **W Connect → Sharing & access → Phone alerts**. **On** sends "An agent finished." and nothing else about it. **With names** adds the thread title and the project name. Neither sends prompts, replies or file names.

A tap opens the thread. An alert has no buttons, so approving something always means opening the app first and seeing what is asked.

Alerts go from the computer to Expo, and from there to Apple or Google. They see the text, a random computer id and a random thread id.

## Lose a phone

Choose **Revoke** next to it on the computer, under **Sharing & access**. It is out at once and gets no more alerts. The app drops what it shows and deletes the session the next time it is told.

The session is in the phone's secure storage, only readable while the phone is unlocked and left out of backups. On an iPhone it can outlive deleting the app, so choose **Remove from this phone** first.

## Build it

The app has its own packages. Nothing of it is part of the desktop build.

```sh
cd apps/mobile
bun install
bun run check
bun test src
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

`bun test src` in `apps/mobile` pairs with a real host that has a fake agent, over loopback and over a real relay. It covers lost connections, a restarted host, two screens on one thread, revoking, and what an alert holds.

After `bun run build:web` in the root and `bun run web` in `apps/mobile`, `bun scripts/checks/devices/mobile.ts` uses the app in a phone-sized browser from pairing to revoking, with a fake push service. Everything stays on this computer.
