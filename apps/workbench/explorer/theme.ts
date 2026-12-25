// Adapted from W Code apps/web/src/pierre-tree-theme.ts.
import type { CSSProperties, PointerEvent } from "react";
import type { FileTreeIcons } from "@pierre/trees";
import { ICON_CSS } from "./icons";

export const PIERRE_TREE_ICONS = {
  set: "none",
  // Lucide Loader Circle icon, ISC license.
  spriteSheet: `<svg xmlns="http://www.w3.org/2000/svg" width="0" height="0" aria-hidden="true">
    <symbol id="w-tree-icon-loading" viewBox="0 0 24 24">
      <path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" d="M21 12a9 9 0 1 1-6.219-8.56" />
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
    left:-1px;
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
  [data-icon-name='file-tree-icon-chevron'] {
    position:absolute;
    inset-inline-end:8px;
    top:calc(50% - var(--trees-icon-width) / 2);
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
  /* A group. Lucide Layers icon, ISC license. */
  [data-item-type='folder']:not([data-file-icon]) [data-item-section='icon']::after {
    background:var(--muted);
    mask:center / contain no-repeat url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z'/%3E%3Cpath d='M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12'/%3E%3Cpath d='M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17'/%3E%3C/svg%3E");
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
