# Sources and notices

W Code Bun is a new workbench using selected code and design assets from the following local checkouts. The source repositories are not required at build time.

- W Code, WolfsCoding/w-code at `091905a84ff3a62d0b2a33871d64ce83513d7188`. The Electrobun setup, launch conventions and Windows window controls adapt apps/electrobun. The W mark and provider icons come from apps/desktop/extensions/wc-threads/media. The Windows icon comes from apps/desktop/resources/win32. The layout, sidebar and composer draw on the extension CSS, workbench themes and apps/marketing/public/editor/workspace.png, copied to docs/w-code.png. The Git adapter follows the NUL-delimited status and diff conventions in W Code. See the [Code - OSS MIT notice](licenses/code-oss.txt).
- T3 Code, pingdotgg/t3code at `05006a85a84131e21635a042602c62f866852396`. The thread title normalization, frontend directory validation and provider arguments adapt packages/client-runtime/src/operations/threadTitle.ts, apps/desktop/src/app/DesktopCustomFrontend.ts and apps/server/src/textGeneration/{Codex,Claude}TextGeneration.ts. File limits and relative path checks also follow its workspace implementation. Provider icons carry T3 attribution. See the [T3 MIT notice](licenses/t3code.txt).
- Inter is distributed through @fontsource-variable/inter. See the [SIL Open Font License](licenses/inter.txt).
- The navigation sprite adapts nine [Codicons](https://github.com/microsoft/vscode-codicons) by Microsoft and contributors from W Code's @vscode/codicons 0.0.46-63 into SVG symbols. See [CC BY 4.0](licenses/codicons.txt). The titlebar controls and project monograms adapt W Code's titlebarPart.ts and wc-threads/src/catalog.ts under the Code - OSS and T3 notices above.

The W Code identity and reference artwork are retained for this local project. No new license is granted for those assets. Check their terms and the bundled dependency notices before redistributing a release.
