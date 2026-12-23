# Prompt links

A prompt link opens W Code with a prompt filled in as the draft of a new thread. It never sends, and it does not change permissions, branch or worktree. Links open in the desktop app on Windows, also when it is closed.

Copy one with **Copy prompt link** on a sent message, or with **Copy prompt link** and **Copy prompt link with repo and model** in Commands for the text in the composer. By hand, URL-encode the values:

```text
w-code://new?prompt=Rate%20my%20naming
w-code://new?prompt=Fix%20the%20build&repo=owner/name&provider=codex&model=gpt-6.3-astra
w-code://new?pr=owner/name/123&prompt=Fix%20the%20failing%20check
```

| Parameter  | Description                                                                                                    |
| ---------- | -------------------------------------------------------------------------------------------------------------- |
| `prompt`   | The draft, up to 8,000 characters. Required unless `pr` is set.                                                |
| `repo`     | `owner/name` or the address of a GitHub repository. Without it the thread has no project.                      |
| `provider` | `codex` or `claude`.                                                                                           |
| `model`    | ID or name of one of that provider's models. A missing provider or model falls back, with a notice.            |
| `pr`       | `owner/name/123` or the address of a pull request. Its address is added to the prompt. Nothing is checked out. |

`repo` picks the project you used last among those whose `origin` is that repository. When there is none, W Code asks whether to clone it, and you choose the folder, or to start without a project.

Links come from outside, so characters a reader cannot see are removed, and W Code asks before it adds such a prompt. Many sites, GitHub among them, do not turn `w-code:` addresses into clickable links.

Windows hands a link to the forwarder described in [W Connect](connect.md), which leaves it as a file in `links` in the profile directory. A running app watches that folder. If the link is still there after two seconds, the forwarder starts the app.
