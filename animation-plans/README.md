# Animation Improvement Plans (`pet-food-mirror`)

Baseline commit: `a4fd601`
Methodology: Emil Kowalski animation philosophy (`improve-animations` + `animation-performance`, targeting 120Hz / 8ms mobile frame budget).

| # | Plan | Severity | Category | Status |
| :--- | :--- | :---: | :--- | :---: |
| 001 | [001-motion-tokens-and-press-feedback.md](./001-motion-tokens-and-press-feedback.md) | HIGH | Easing, Physicality & Cohesion | DONE |
| 002 | [002-interruptible-drawer-and-card-entrance.md](./002-interruptible-drawer-and-card-entrance.md) | HIGH | Interruptibility & Origin | DONE |
| 003 | [003-frame-budget-and-reduced-motion.md](./003-frame-budget-and-reduced-motion.md) | HIGH | Performance & Accessibility | DONE |

## Recommended Execution Order

1. `001` — Establish shared motion tokens (`--ease-out`, `--ease-in-out`, `--ease-drawer`) and tactile `:active` press feedback across `server/public/index.html` and `server/src/mcp/uiCards.js`.
2. `002` — Replace teleporting `display: none` drawer and abrupt card/toast mounting with interruptible GPU-composited transitions (`transform`, `opacity`).
3. `003` — Remove main-thread / repaint hotspots (`backdrop-filter` blur on sticky header, touch-ungated `:hover` transforms, scroll-hijacking during streaming) and fix `prefers-reduced-motion` so opacity/color feedback survives.
