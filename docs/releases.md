# Windows releases

W Code publishes installers and signed updates to [WolfsCoding/w-code-bun](https://github.com/WolfsCoding/w-code-bun/releases). Extract the entire Windows x64 Setup ZIP, including the `.installer` folder, and run the EXE beside it. Update signatures authenticate the manifest and archive digest. The installer does not have a Windows Authenticode signature.

## GitHub Actions

The [Release workflow](../.github/workflows/release.yml) follows T3 Code's release process. The workflow uses the repository token to publish, with write access confined to publication and Nightly feed maintenance. Configure the `releases` environment with the `WCB_SIGNING_KEY_PEM` secret containing the private Ed25519 PEM corresponding to the pinned [public key](../apps/desktop/src/release.ts). Keep the key outside Git and back it up securely. Scope access to trusted release branches and tags. Use the repository variable `PAUSE_NIGHTLY=true` to suspend scheduled runs.

| Mode | Trigger | Result |
| --- | --- | --- |
| Preview | Run **Release** manually with the default selection | A draft with a separate application ID and no automatic updates or signing key. |
| Nightly | Run manually on main, or let the schedule check at minutes 8 and 38 every hour | A versioned prerelease such as `v0.1.1-nightly.20261227.13`. Scheduled runs require new commits and at least six hours since the last Nightly. |
| Stable | Select Stable on main to promote the latest Nightly commit, or push a stable tag such as `v0.1.1` on a commit contained in main | The latest release. Manual promotion defaults to the version previewed by Nightly and accepts a version override. |

Each Windows build runs type checks, release and updater tests, a native download test and a browser test. The publisher stages all required assets on a draft and verifies the uploads before publishing. Retrying a published version leaves its files untouched.

Stable installations read `releases/latest/download`. Electrobun calls Nightly `canary` and needs a fixed folder for the native updater. The workflow mirrors the versioned Nightly's native archive, checksum, metadata and signed manifest under `releases/download/update-feed`. The last upload is T3 Code's `nightly.json` pointer. Scheduled runs check the pointer even when no build is due. Keep this prerelease mutable. Installers and release notes remain on the individual version tags.

## Commit history

The build verifies the previous channel manifest and adds every commit from its revision (exclusive) to the new revision (inclusive). The first release starts at HEAD. The app shows newer versions in separate sections with links to their GitHub releases. Switching channels opens the selected version's installer page.

## Local verification

From a Windows x64 checkout with Bun 1.4.3, run the following commands. The local signing key defaults to `$HOME/.w-code-release.pem`. Override the path with `WCB_SIGNING_KEY`. To carry history forward locally set `WCB_PREVIOUS_RELEASE` to the previous channel's signed JSON and use a full checkout.

```powershell
bun install --frozen-lockfile
bun test ./.github/scripts/ ./packages/update/ ./packages/preferences/ ./apps/desktop/scripts/releaseHistory.test.ts
bun apps/desktop/scripts/checks/update-native.ts
bun run release preview 0.1.1-preview.20261227.1
bun run release nightly 0.1.1-nightly.20261227.1
bun run release stable 0.1.0
bun --bun playwright install chromium
bun apps/web/scripts/checks/app/update.ts
```

Local builds write to `artifacts/releases/<channel>/<version>/` and never publish. Preview only produces the installer. Stable and Nightly each produce the installer and four updater files.
