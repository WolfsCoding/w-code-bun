const names: Record<string, string> = {
  Control: "Ctrl",
  Escape: "Esc",
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
};

/** How the app writes a chord, from `aria-keyshortcuts` or a stored binding: "Ctrl+Shift+E". */
export const shortcutText = (chord: string) =>
  chord
    .split("+")
    .map((key) => names[key] ?? key)
    .join("+");
