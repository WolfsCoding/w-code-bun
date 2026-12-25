# Workbench dialogs and menus

Import components and types from `apps/workbench/src/ui/dialogs.tsx` (including styles). Render under `.workbench` to inherit the active theme. The browser top layer keeps popups above the editor and clipped panes. This requires a webview with native dialogs and the Popover API, as used in the Windows build.

## Palette and confirmation

The workbench holds one `WorkbenchDialog | null` in state. Call `show` with an original `Dialog` or a `Confirmation`. The existing `Palette` host renders the correct surface. Feature code owns labels, commands, filtering inputs and workbench state.

```tsx
const items: Action[] = [["New file", newFile], ["Save file", save, "Ctrl+S"]];
show({ title: "Type a command", items });
show({ title: "Thread title", items: [], value: thread.title, submit: rename });
show({
  title: "Discard changes?",
  description: "Reloading this file will replace your unsaved edits.",
  confirmLabel: "Discard and reload",
  destructive: true,
  onConfirm: reloadFromDisk,
});
```

- An `Action` is still `[label, action, hint?]`. A plain list filters by label. The input retains focus and announces the active option. Enter invokes a nonempty trimmed submission when provided, otherwise the selected action. The palette closes before invoking the callback. Adding an `anchor` element to a list opens a bottom-end menu instead. Set `keyboard` from `event.detail === 0` on a button click.
- A confirmation uses an alert dialog. `cancelLabel` defaults to Cancel. Add a `secondary` action tuple for an alternative such as Save and close. Only non-destructive confirmations can opt into `initialFocus: "confirm"`. Backdrop presses do nothing. Escape cancels. Return a Promise from either action to keep the dialog busy until completion. Rejection shows an inline error and allows retry. Close handlers should clear only the same request if actions can replace it.
- For local state, mount `<ConfirmDialog dialog={confirmation} close={close} />` or `<Modal label="Settings" close={close}>…</Modal>`. A modal returns focus to the prior control if still present. Mark one child with `data-initial-focus` to override the first focusable control. Inside a modal, render popovers as descendants so they stay in its focus scope. Window-level shortcuts should respect `dialog:modal`. Use `preventDefault()` when a child consumes Escape or Tab.

## Anchored surfaces

Mount only while open. Pass a button element or a stored viewport point `{x: event.clientX, y: event.clientY}` for context menus. Provide the accessible label, `aria-haspopup` and `aria-expanded` on the trigger. Toggle in the trigger handler. Outside pointer presses and focus changes dismiss without swallowing the next interaction.

```tsx
const [anchor, setAnchor] = useState<HTMLButtonElement>();
const items: MenuItem[] = [
  ["Save", save, "Ctrl+S"],
  { label: "Copy", children: [["Path", copyPath], ["Name", copyName]] },
  { label: "Remove", destructive: true, separatorBefore: true, action: askToRemove },
];
return <>
  <button aria-haspopup="menu" aria-expanded={!!anchor}
    onClick={e => setAnchor(anchor ? undefined : e.currentTarget)}>File</button>
  {anchor && <ActionMenu anchor={anchor} label="File" items={items}
    onClose={() => setAnchor(undefined)} />}
</>;
```

- `ActionMenu` defaults to bottom-start and focuses the first enabled action. Use `keyboard={false}` for pointer invocation. Menu entries also support `icon`, `hint`, `disabled` and `checked` (radio choice). Arrow keys, Home, End, Enter and Space navigate and activate. Escape or Left returns from a submenu. Tab closes the menu and continues from its trigger. A custom `onKeyDown` can prevent default handling for application menu navigation.
- `<Popover anchor={anchor} label="Settings" onClose={close}>…</Popover>` supports arbitrary controls in a non-modal dialog. It defaults to bottom-center and `initialFocus="first"`. Use `"surface"` to focus the container. Both components accept `className`, `side` (top, bottom, left, right) and `align` (start, center, end). The surface flips or shifts into view as space permits.

## Checks and references

Run `bun test apps/workbench/src/ui/dialogs.test.ts` for component checks. Run `bun run build:web` then `bun apps/workbench/scripts/checks/app/dialogs.ts` for the isolated Orbit workbench. Set `WCB_DIALOG_SHOTS` to a separate output directory for PNGs. The script uses a temporary database and project, and calls no agents.

The local references were W Code's `wc-midnight.json`, web `components/ui/{command,alert-dialog,popover}.tsx` and `index.css`, plus T3 Code's web `contextMenuFallback.keyboard.browser.test.ts`, `components/ui/dialog.browser.test.tsx` and `CommandPalette.tsx`. This shell uses the local command list. It does not implement T3's per-window confirmation queue or the upstream palette's remote project and search flows.
