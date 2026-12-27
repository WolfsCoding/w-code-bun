import { useLayoutEffect, useRef, type MouseEvent } from "react";

// Keyboard navigation and filtering reveal the active option. Hovering a clipped
// row should highlight it without moving the list under the pointer.
export function useOptionScroll<T>(
  active: string | undefined,
  highlight: (value: T) => void,
  query?: string,
) {
  const hovered = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (active && active !== hovered.current)
      document.getElementById(active)?.scrollIntoView({ block: "nearest" });
    hovered.current = undefined;
  }, [active, query]);
  return (event: MouseEvent<HTMLElement>, value: T) => {
    if (event.currentTarget.id === active) return;
    hovered.current = event.currentTarget.id;
    highlight(value);
  };
}
