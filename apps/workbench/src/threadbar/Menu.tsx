import { useLayoutEffect, useRef, type ReactNode } from "react";
import { Check, ChevronRight } from "@w-code/icons";
import { shortcutText } from "../ui/shortcut";

export type MenuItem = {
  label: string;
  run: () => void;
  icon?: ReactNode;
  checked?: boolean;
  destructive?: boolean;
  disabled?: boolean;
  shortcut?: string;
  sub?: boolean;
  divider?: boolean;
};
export type MenuState = { x: number; y: number; items: MenuItem[]; anchor: HTMLElement };

export function Menu({ menu, close }: { menu: MenuState; close: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = ref.current!;
    box.style.left = Math.max(6, Math.min(menu.x, innerWidth - box.offsetWidth - 6)) + "px";
    box.style.top = Math.max(6, Math.min(menu.y, innerHeight - box.offsetHeight - 6)) + "px";
    box.querySelector("button")?.focus({ preventScroll: true });
    const dismiss = (e: Event) => {
      if (!box.contains(e.target as Node)) close();
    };
    document.addEventListener("pointerdown", dismiss, true);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", dismiss, true);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
    };
  }, [menu]);
  return (
    <div
      ref={ref}
      className="tb-menu scroll"
      role="menu"
      aria-label="Thread options"
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        const buttons = Array.from(
          e.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"),
        );
        const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
        if (e.key === "Escape" || e.key === "Tab") {
          close();
          menu.anchor.focus();
          return;
        }
        if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return;
        e.preventDefault();
        buttons[
          e.key === "Home"
            ? 0
            : e.key === "End"
              ? buttons.length - 1
              : (i + (e.key === "ArrowUp" ? -1 : 1) + buttons.length) % buttons.length
        ]?.focus();
      }}
    >
      {menu.items.map((item) => (
        <button
          key={item.label}
          role={item.checked === undefined ? "menuitem" : "menuitemcheckbox"}
          aria-checked={item.checked}
          aria-keyshortcuts={item.shortcut?.replace("Ctrl", "Control")}
          data-shortcut={item.shortcut && shortcutText(item.shortcut)}
          className={item.divider ? "tb-divided" : ""}
          data-destructive={item.destructive || undefined}
          disabled={item.disabled}
          onClick={() => {
            close();
            item.run();
          }}
        >
          <span className="tb-tick">{item.checked ? <Check /> : item.icon}</span>
          {item.label}
          {item.sub && <ChevronRight />}
        </button>
      ))}
    </div>
  );
}
