// Adapted from W Code apps/web/src/pierre-tree-theme.ts.
import type { CSSProperties, PointerEvent } from "react";
import type { FileTreeIcons } from "@pierre/trees";
import paths from "@w-code/icons/paths";
import { ICON_CSS } from "./icons";

export const PIERRE_TREE_ICONS = {
  set: "none",
  spriteSheet: `<svg xmlns="http://www.w3.org/2000/svg" width="0" height="0" aria-hidden="true">
    <symbol id="w-tree-icon-loading" viewBox="0 0 24 24">
      <path fill="currentColor" d="${paths["loader-2"]}" />
    </symbol>
  </svg>`,
} satisfies FileTreeIcons;

export const PIERRE_TREE_UNSAFE_CSS = `
  :host {
    --trees-bg-override: transparent;
    --trees-selected-bg-override: var(--active);
    --trees-bg-muted-override: var(--hover);
    --trees-accent-override:var(--blue);
    --trees-git-added-color-override:var(--positive);
    --trees-git-untracked-color-override:var(--positive);
    --trees-git-modified-color-override:light-dark(#906000,#e3c38e);
    --trees-git-deleted-color-override:var(--negative);
    --trees-border-color-override: color-mix(in srgb, currentColor 14%, transparent);
    --trees-font-family-override: var(--font-ui, Inter), "Segoe UI", sans-serif;
    --trees-font-size-override: 0.875rem;
    --trees-icon-width-override: 18px;
  }
  [data-truncate-content='visible'] { overflow: hidden; text-overflow: ellipsis; }
  [data-truncate-marker] { display: none; }
  [data-file-tree-virtualized-scroll] { padding-inline: 7px 8px; }
  ::-webkit-scrollbar-button { display: none; }
  [data-file-tree-virtualized-scroll]::-webkit-scrollbar-thumb {
    background: color-mix(in srgb, var(--fg) 28%, transparent);
    border: none;
    border-radius: 3px;
  }
  [data-file-tree-virtualized-scroll]::-webkit-scrollbar-thumb:hover {
    background: color-mix(in srgb, var(--fg) 45%, transparent);
  }
  button[data-type='item'], button[data-type='item']::before { border-radius: 6px; }
  button[data-type='item'] { gap: 6px; font-weight:400; }
  button[data-type='item']::after {
    content:"";
    position:absolute;
    left:1px;
    top:20%;
    width:3px;
    height:60%;
    border-radius:2px;
    background:var(--blue);
    pointer-events:none;
    opacity:0;
    transform:scaleY(0.35);
  }
  button[data-item-selected='true']::after { opacity:1; transform:none; }
  /* The arrow is at the end of the row, and a long name stops before it. */
  button[data-item-type='folder'] { padding-inline-end:30px; }
  [data-item-section='icon'] svg[data-icon-name='file-tree-icon-chevron'] {
    position:absolute;
    inset-inline-end:10px;
    top:calc(50% - 7px);
    width:14px;
    height:14px;
  }
  ${ICON_CSS}
  [data-item-type='file'] [data-item-section='icon'] svg { display:none; }
  [data-item-section='icon']::after {
    content:"";
    flex:none;
    width:var(--trees-icon-width);
    height:var(--trees-icon-width);
    background:var(--icon) center / contain no-repeat;
    filter:var(--icon-filter);
  }
  /* A group. */
  [data-item-type='folder']:not([data-file-icon]) [data-item-section='icon']::after {
    background:var(--muted);
    mask:center / contain no-repeat url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='${paths.layers}'/%3E%3C/svg%3E");
  }
  [data-item-type='folder'][aria-expanded='true']:not([data-file-icon]) [data-item-section='icon']::after { background:var(--blue); }
  @media (forced-colors: none) {
    button[data-item-focused='true']:not(:focus-visible)::before { outline: none; }
  }
  [data-item-section='icon'] svg {width:var(--trees-icon-width);height:var(--trees-icon-width)}
  /* The color of the name tells that something changed. */
  [data-item-section='git'] {display:none}
  [data-folder-change] {--folder-color:var(--trees-git-modified-color)}
  [data-folder-change='untracked'],[data-folder-change='added'] {--folder-color:var(--positive)}
  [data-folder-change='deleted'] {--folder-color:var(--negative)}
  [data-folder-change] [data-item-section='content'] {color:var(--folder-color)}
  svg[data-icon-name='w-tree-icon-loading'] { opacity: 0.6; }
  @media (forced-colors: active) {
    :host {
      --trees-selected-bg-override: Highlight;
      --trees-selected-fg-override: HighlightText;
      --trees-selected-focused-border-color-override: HighlightText;
    }
    button[data-item-selected='true'] { forced-color-adjust: none; }
    button[data-item-selected='true'] * { color: HighlightText; }
  }
  @media (prefers-reduced-motion: no-preference) {
    button[data-type='item'] { transition: background-color 100ms ease-out; }
    button[data-type='item']::after { transition: opacity 100ms ease-out, transform 150ms ease-out; }
    [data-icon-name='file-tree-icon-chevron'] { transition: transform 140ms ease-out, color 100ms ease-out; }
    svg[data-icon-name='w-tree-icon-loading'] { animation: w-tree-spin 1s linear infinite; }
  }
  @keyframes w-tree-spin { to { transform: rotate(360deg); } }
`;

export function pierreTreeStyle(colorScheme: "light" | "dark"): CSSProperties {
  return {
    colorScheme,
    ["--trees-fg-override" as string]: "var(--fg)",
    ["--trees-fg-muted-override" as string]: "var(--muted)",
    ["--trees-status-ignored-override" as string]: "var(--muted)",
  };
}

// Clipped labels are unreadable and the tree cannot scroll sideways, so a clipped row gets its full name as a tooltip.
export function titleClippedPierreTreeRow(event: PointerEvent<HTMLElement>) {
  const row = event.nativeEvent
    .composedPath()
    .find(
      (node): node is HTMLElement =>
        node instanceof HTMLElement && node.matches("button[data-type='item']"),
    );
  if (!row) return;
  const label = row.getAttribute("aria-label");
  const clipped = Array.from(
    row.querySelectorAll<HTMLElement>("[data-truncate-container='truncate']"),
  ).some((element) => element.scrollWidth > element.clientWidth);
  row.toggleAttribute("data-tip", !!label && clipped);
}
