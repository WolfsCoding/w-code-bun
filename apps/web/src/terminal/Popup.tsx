import { useLayoutEffect, useRef, type ReactNode } from "react";
import { shortcutText } from "../ui/shortcut";

/** An item without an action is shown but cannot be used now. */
export type Menu = {
  x: number;
  y: number;
  items: [name: string, run: (() => void) | undefined, key?: string, icon?: ReactNode][];
};
export function Popup({ menu, dismiss }: { menu: Menu; dismiss: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = ref.current!;
    node.style.left = Math.max(4, Math.min(menu.x, innerWidth - node.offsetWidth - 8)) + "px";
    node.style.top = Math.max(4, Math.min(menu.y, innerHeight - node.offsetHeight - 8)) + "px";
    node.querySelector<HTMLElement>("button:enabled")?.focus({ preventScroll: true });
    function outside(e: globalThis.PointerEvent) {
      if (!node.contains(e.target as Node)) dismiss();
    }
    window.addEventListener("pointerdown", outside, true);
    return () => window.removeEventListener("pointerdown", outside, true);
  }, [menu]);
  return (
    <div
      ref={ref}
      className="term-popup"
      role="menu"
      onKeyDown={(e) => {
        if (e.key === "Escape") dismiss();
        const buttons = Array.from(ref.current!.querySelectorAll<HTMLElement>("button:enabled"));
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          buttons[
            (buttons.indexOf(e.target as HTMLElement) +
              (e.key === "ArrowDown" ? 1 : -1) +
              buttons.length) %
              buttons.length
          ].focus();
        }
      }}
    >
      {menu.items.map(([name, run, key, icon]) => (
        <button
          key={name}
          role="menuitem"
          disabled={!run}
          onClick={() => {
            dismiss();
            run?.();
          }}
        >
          {icon}
          {name}
          <kbd>{key && shortcutText(key)}</kbd>
        </button>
      ))}
    </div>
  );
}
