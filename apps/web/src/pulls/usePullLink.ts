import type { MouseEvent } from "react";
import { pullReference } from "@w-code/pulls/model";
import { usePreferences } from "../settings/context";

/** Leave modified clicks and ordinary web links to the browser link handler. */
export function usePullLink() {
  const { openPullsInApp } = usePreferences();
  return (event: MouseEvent<HTMLAnchorElement>) => {
    if (
      !openPullsInApp ||
      event.defaultPrevented ||
      event.button !== 0 ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    const pull = pullReference(event.currentTarget.href);
    if (!pull) return;
    event.preventDefault();
    window.dispatchEvent(new CustomEvent("wcb:open-pulls", { detail: pull }));
  };
}
