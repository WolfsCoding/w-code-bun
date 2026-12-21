# Sources and notices

W Code Bun is a new workbench using selected code and design assets from the following local checkouts. The source repositories are not required at build time.

- W Code, WolfsCoding/w-code at `091905a84ff3a62d0b2a33871d64ce83513d7188`. The Electrobun setup, launch conventions and Windows window controls adapt apps/electrobun. The W mark and provider icons come from apps/desktop/extensions/wc-threads/media. The Windows icon comes from apps/desktop/resources/win32. The layout, sidebar and composer draw on the extension CSS, workbench themes and apps/marketing/public/editor/workspace.png, copied to docs/w-code.png. The Git adapter follows the NUL-delimited status and diff conventions in W Code. See the [Code - OSS MIT notice](licenses/code-oss.txt).
- T3 Code, pingdotgg/t3code at `05006a85a84131e21635a042602c62f866852396`. The thread title normalization, frontend directory validation and provider arguments adapt packages/client-runtime/src/operations/threadTitle.ts, apps/desktop/src/app/DesktopCustomFrontend.ts and apps/server/src/textGeneration/{Codex,Claude}TextGeneration.ts. File limits and relative path checks also follow its workspace implementation. Provider icons carry T3 attribution. See the [T3 MIT notice](licenses/t3code.txt).
- Explorer adapts W Code's apps/web/src/pierre-icons.ts, pierre-tree-theme.ts and components/chat/PierreEntryIcon.tsx, along with T3 Code's FileBrowserPanel interactions and composerTrigger link escaping. The tree uses @pierre/trees 1.4.0, Apache-2.0. Its package includes LICENSE.md and NOTICE.md. Sprite source comments retain the Lucide, Simple Icons and Pierre icon credits.
- Inter is distributed through @fontsource-variable/inter. See the [SIL Open Font License](licenses/inter.txt).
- The terminal adapts W Code's thread tools, pane headers and W Midnight terminal palette. It renders with [xterm.js](licenses/xterm.txt) and the [fit addon](licenses/xterm-fit.txt), both MIT licensed.

The W Code identity and reference artwork are retained for this local project. No new license is granted for those assets. Check their terms and the bundled dependency notices before redistributing a release.
