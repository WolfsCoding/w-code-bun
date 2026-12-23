// Adapted from W Code apps/web/src/pierre-tree-theme.ts.
import type { CSSProperties, PointerEvent } from "react";

export const PIERRE_TREE_UNSAFE_CSS = `
  :host {
    --trees-bg-override: transparent;
    --trees-selected-bg-override: var(--active);
    --trees-hover-bg-override: var(--hover);
    --trees-accent-override:var(--blue);
    --trees-git-added-color-override:var(--positive);
    --trees-git-untracked-color-override:var(--positive);
    --trees-git-modified-color-override:light-dark(#906000,#e3c38e);
    --trees-git-deleted-color-override:var(--negative);
    --trees-border-color-override: color-mix(in srgb, currentColor 14%, transparent);
    --trees-font-family-override: var(--font-ui, Inter), "Segoe UI", sans-serif;
    --trees-font-size-override: 0.8125rem;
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
  button[data-type='item'], button[data-type='item']::before { border-radius: 4px; }
  button[data-type='item'] { gap: 5px; font-weight:400; }
  [data-item-type='folder'] [data-item-section='icon'] { width:36px;flex:0 0 36px;gap:4px; }
  [data-item-type='folder'] [data-item-section='icon']::after {
    content:"";
    width:16px;
    height:16px;
    background:var(--muted);
    mask:center / contain no-repeat url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath d='M1.5 4v8.25A1.25 1.25 0 0 0 2.75 13.5h10.5a1.25 1.25 0 0 0 1.25-1.25v-6.5a1.25 1.25 0 0 0-1.25-1.25H7.5L6 2.75H2.75A1.25 1.25 0 0 0 1.5 4Z' fill='none' stroke='black' stroke-linejoin='round'/%3E%3C/svg%3E");
  }
  @media (forced-colors: none) {
    button[data-item-focused='true']:not(:focus-visible)::before { outline: none; }
    button[data-item-type='folder']:is([data-item-selected='true'],[data-item-focused='true']) {
      background-color: var(--active);
      font-weight: 550;
      [data-item-section='icon'] { color: var(--blue); }
      [data-item-section='icon']::after { background: var(--blue); }
    }
  }
  [data-item-type='file'] [data-item-section='icon'] {margin-inline-start:20px}
  [data-item-section='icon'] svg {width:16px;height:16px}
  [data-item-section='git'] {font-size:11px}
  [data-folder-change] {--folder-color:var(--trees-git-modified-color)}
  [data-folder-change='untracked'],[data-folder-change='added'] {--folder-color:var(--positive)}
  [data-folder-change='deleted'] {--folder-color:var(--negative)}
  [data-folder-change] :is([data-item-section='content'],[data-item-section='git'],[data-icon-name='file-tree-icon-dot']) {color:var(--folder-color)}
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
