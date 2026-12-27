const names: Record<string, string> = {
  Control: "Ctrl",
  Escape: "Esc",
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
};

/** The keys of a chord, from `aria-keyshortcuts` or a stored binding. The last one can be "+". */
export const chordKeys = (chord: string) => chord.split(/\+(?=.)/).map((key) => names[key] ?? key);

/** How the app writes a chord where only text fits: "Ctrl+Shift+E". */
export const shortcutText = (chord: string) => chordKeys(chord).join("+");
