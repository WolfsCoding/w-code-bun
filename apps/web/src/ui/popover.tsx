import { Fragment, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Check, ChevronRight } from "@w-code/icons";
import type { Action } from "./dialogs";

type Anchor = HTMLElement | { x: number; y: number };
type Placement = {
  anchor: Anchor;
  side?: "top" | "bottom" | "left" | "right";
  align?: "start" | "center" | "end";
  label: string;
  onClose: () => void;
  className?: string;
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
};

// Measure in viewport coordinates. Native popovers escape clipping and stacking
// contexts while retaining the workbench theme and the modal's focus scope.
export function place(
  node: HTMLElement,
  anchor: Anchor,
  side: Placement["side"],
  align: Placement["align"],
) {
  const box =
    anchor instanceof HTMLElement ? anchor.getBoundingClientRect() : new DOMRect(anchor.x, anchor.y);
  node.style.setProperty("--anchor-width", box.width + "px");
  const gap = anchor instanceof HTMLElement ? 4 : 0;
  const { offsetWidth: width, offsetHeight: height } = node;
  const clamp = (n: number, limit: number) => Math.max(4, Math.min(n, limit - 4));
  const cross = (start: number, size: number) =>
    start + size * (align === "end" ? 1 : align === "center" ? 0.5 : 0);
  function main(start: number, end: number, size: number, limit: number, before: boolean) {
    const roomBefore = start - gap - 4;
    const roomAfter = limit - end - gap - 4;
    if ((before ? roomBefore : roomAfter) < size) before = roomBefore > roomAfter;
    return before ? start - gap - size : end + gap;
  }
  const vertical = side === "top" || side === "bottom";
  const x = vertical
    ? cross(box.left, box.width - width)
    : main(box.left, box.right, width, innerWidth, side === "left");
  const y = vertical
    ? main(box.top, box.bottom, height, innerHeight, side === "top")
    : cross(box.top, box.height - height);
  node.style.left = Math.round(clamp(x, innerWidth - width)) + "px";
  node.style.top = Math.round(clamp(y, innerHeight - height)) + "px";
}

type PopoverProps = Placement & {
  children: ReactNode;
  id?: string;
  role?: "dialog" | "menu" | "listbox";
  initialFocus?: "surface" | "first" | "none";
  nested?: boolean;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
};

export function Popover({
  anchor,
  side = "bottom",
  align = "center",
  label,
  onClose,
  className = "",
  children,
  id,
  role = "dialog",
  onKeyDown,
  initialFocus = "first",
  nested = false,
  onMouseEnter,
  onMouseLeave,
}: PopoverProps) {
  const surface = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  useLayoutEffect(() => {
    close.current = onClose;
  });
  useLayoutEffect(() => {
    const node = surface.current!;
    const trigger = anchor instanceof HTMLElement ? anchor : null;
    const origin = trigger ?? document.activeElement;
    const update = () => {
      if (trigger && !trigger.getClientRects().length) return close.current();
      place(node, anchor, side, align);
    };
    node.showPopover();
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    if (trigger) observer.observe(trigger);
    const outside = (e: Event) => {
      const target = e.target as Node;
      if (!node.contains(target) && !trigger?.contains(target)) close.current();
    };
    const blur = () => close.current();
    const listeners = new AbortController();
    const options = { capture: true, signal: listeners.signal };
    window.addEventListener("resize", update, options);
    document.addEventListener("scroll", update, options);
    if (!nested) {
      document.addEventListener("pointerdown", outside, options);
      document.addEventListener("focusin", outside, options);
      window.addEventListener("blur", blur, { signal: listeners.signal });
    }
    const first = Array.from(
      node.querySelectorAll<HTMLElement>(
        "button:enabled,input:enabled,select:enabled,textarea:enabled,[href],[tabindex='0']",
      ),
    ).find((el) => el.checkVisibility({ visibilityProperty: true }) && !el.closest("[inert]"));
    if (initialFocus !== "none")
      (initialFocus === "first" && first ? first : node).focus({ preventScroll: true });
    return () => {
      listeners.abort();
      observer.disconnect();
      const restore = node.contains(document.activeElement);
      node.hidePopover();
      if (restore && origin instanceof HTMLElement && origin.isConnected)
        origin.focus({ preventScroll: true });
    };
  }, [anchor, side, align, initialFocus, nested]);
  return (
    <div
      ref={surface}
      id={id}
      popover="manual"
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      role={role}
      aria-label={label}
      tabIndex={-1}
      className={"wc-popover " + className}
      onKeyDown={(e) => {
        onKeyDown?.(e);
        if (!e.defaultPrevented && e.key === "Escape" && !e.nativeEvent.isComposing) {
          e.preventDefault();
          e.stopPropagation();
          if (!e.repeat) onClose();
        }
      }}
    >
      {children}
    </div>
  );
}

export type MenuItem =
  | Action
  | {
      label: string;
      action?: () => void;
      /** A middle click or platform modifier selects the alternate destination. */
      alternate?: () => void;
      hint?: ReactNode;
      icon?: ReactNode;
      children?: MenuItem[];
      disabled?: boolean;
      checked?: boolean;
      destructive?: boolean;
      separatorBefore?: boolean;
    };

type MenuProps = Placement & {
  items: MenuItem[];
  /** Says what the items are for, above them. */
  header?: ReactNode;
  footer?: ReactNode;
  keyboard?: boolean;
};

export function ActionMenu(props: MenuProps) {
  return <MenuLevel {...props} dismiss={props.onClose} />;
}

function MenuLevel({
  items,
  header,
  footer,
  keyboard = true,
  onClose,
  dismiss,
  nested = false,
  onKeyDown,
  align = "start",
  ...props
}: MenuProps & { dismiss: () => void; nested?: boolean }) {
  const [child, open] = useState<{ index: number; anchor: HTMLButtonElement; keyboard: boolean }>();
  const entries = items.map((item) =>
    Array.isArray(item) ? { label: item[0], action: item[1], hint: item[2] } : item,
  );
  const branch = child && entries[child.index];
  function keys(e: KeyboardEvent<HTMLDivElement>) {
    if (e.target instanceof Element && e.target.closest('[role="menu"]') !== e.currentTarget) return;
    if (e.nativeEvent.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    onKeyDown?.(e);
    if (e.defaultPrevented) return;
    const buttons = Array.from(
      e.currentTarget.querySelectorAll<HTMLButtonElement>(":scope > button:enabled"),
    );
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const current = buttons[index];
    const count = buttons.length;
    let next;
    switch (e.key) {
      case "Home":
        next = buttons[0];
        break;
      case "End":
        next = buttons.at(-1);
        break;
      case "ArrowDown":
        next = buttons[(index + 1) % count];
        break;
      case "ArrowUp":
        next = buttons[index <= 0 ? count - 1 : index - 1];
        break;
      case "ArrowRight":
        if (current?.hasAttribute("aria-haspopup")) current.click();
        else return;
        break;
      case "Escape":
      case "ArrowLeft":
        if (child) {
          if (!e.repeat) open(undefined);
        } else if (nested && e.key === "ArrowLeft") onClose();
        else return;
        break;
      case "Tab":
        flushSync(dismiss);
        return;
      default:
        return;
    }
    e.stopPropagation();
    e.preventDefault();
    if (next) {
      open(undefined);
      next.focus({ preventScroll: true });
      next.scrollIntoView({ block: "nearest" });
    }
  }
  return (
    <Popover
      {...props}
      nested={nested}
      align={align}
      role="menu"
      onClose={onClose}
      onKeyDown={keys}
      initialFocus={keyboard ? "first" : nested ? "none" : "surface"}
    >
      {header}
      {entries.map((item, index) => {
        const hasChildren = !!item.children?.length;
        return (
          <Fragment key={index}>
            {item.separatorBefore && index > 0 && <div role="separator" />}
            <button
              type="button"
              role={item.checked == null ? "menuitem" : "menuitemradio"}
              tabIndex={-1}
              aria-checked={item.checked}
              disabled={item.disabled}
              aria-haspopup={hasChildren ? "menu" : undefined}
              aria-expanded={hasChildren ? child?.index === index : undefined}
              data-destructive={item.destructive || undefined}
              onPointerMove={(e) => {
                if (
                  e.pointerType === "touch" ||
                  item.disabled ||
                  (document.activeElement === e.currentTarget &&
                    (!hasChildren || child?.index === index))
                )
                  return;
                e.currentTarget.focus({ preventScroll: true });
                open(hasChildren ? { index, anchor: e.currentTarget, keyboard: false } : undefined);
              }}
              onAuxClick={(e) => {
                if (e.button !== 1 || !item.alternate) return;
                e.preventDefault();
                flushSync(dismiss);
                item.alternate();
              }}
              onClick={(e) => {
                if (hasChildren) open({ index, anchor: e.currentTarget, keyboard: true });
                else {
                  flushSync(dismiss);
                  const alternate = navigator.platform.startsWith("Mac") ? e.metaKey : e.ctrlKey;
                  if (alternate && item.alternate) item.alternate();
                  else item.action?.();
                }
              }}
            >
              {item.checked != null ? (
                item.checked ? (
                  <Check />
                ) : (
                  <span className="wc-check-space" />
                )
              ) : (
                item.icon
              )}
              <span>{item.label}</span>
              {item.hint && <small>{item.hint}</small>}
              {hasChildren && <ChevronRight />}
            </button>
          </Fragment>
        );
      })}
      {footer}
      {child && branch?.children && (
        <MenuLevel
          nested
          anchor={child.anchor}
          keyboard={child.keyboard}
          label={branch.label}
          side="right"
          items={branch.children}
          onClose={() => open(undefined)}
          dismiss={dismiss}
        />
      )}
    </Popover>
  );
}
