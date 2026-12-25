# Design rules

Taken from a before/after video that turns an "AI draft" of a spreadsheet
version-control app into a finished design:
https://x.com/SriNath693/status/2136099012017352950

The layout, features and numbers never change in it. The improvement comes from
removing decoration, tightening density and writing specific labels.

The px values are the ones shown in the video for that app. Use them as a
reference for density, not as fixed sizes.

## 1. Colour

- Use neutral near-black and grey surfaces, not purple-tinted ones.
- No gradients on buttons, selected rows or list items. Use plain grey.
- No glow around buttons or selected items.
- Use one accent colour (blue in the video) for the selected cell, input
  numbers, formulas and the main branch line.
- Keep green and red for meaning, such as gains and losses. Use muted tints, not
  neon.

## 2. Spacing

- Tighten rows so more real content fits on screen.
- Keep one row height within a list.
- Pull content closer to the panel edge.
- Keep related items close: a metric and its change, a name and its dropdown
  arrow.

| Area | What | Before | After |
|---|---|---|---|
| Commit list | Row height | 36px | 32px |
| Commit list | Hover card section | 137px | 122px |
| Commit list | Graph gutter | 28px | 22px |
| Commit list | Branch offset | 18px | 14px |
| Table | Row height | 31px | 28px |
| Table | Two-row block | 63px | 56px |
| Sidebar | Row height | 35px | 32px |
| Sidebar | Section heading gap | 50px | 46px |
| Sidebar | Left inset | 29px | 22px |

## 3. Icons

- No emoji as icons. Use one set of thin line icons.
- Keep icons small with room before the label: 16px icon and 10px gap, not 20px
  and 6px.
- Pick the icon that matches the action: a filter icon for filtering, a commit
  symbol for commit, a history icon for history. No sparkles.

## 4. Radius

- Use small rounded corners on buttons, selected rows, tabs and search, not pill
  shapes.
- Use tighter corners on large panels and hover cards.
- Selected and referenced table cells are square, so they match the grid.
- Use a rounded square for the logo, not a circle.

## 6. Type

- Use a tight, neutral UI font (Inter-like), not a round, geometric one
  (Poppins-like).
