# 003 — Enforce 8ms mobile frame budget, non-hijacking stream scroll, and gentle reduced motion

- **Status**: DONE
- **Commit**: `a4fd601`
- **Severity**: HIGH
- **Category**: Performance / Accessibility / Streaming UX
- **Estimated scope**: 2 files (`server/public/index.html`, `server/src/mcp/uiCards.js`)

## Problem

1. Sticky `.topbar` uses `backdrop-filter: blur(8px)` (`server/public/index.html:106`), triggering continuous compositor blur work on mobile GPUs while scrolling the chat stream.
2. Hover effects (`.pet-capsule:hover`, `.prompt-btn:hover`, `.btn-sm:hover`, `.chip-btn:hover`, `.tool-chip:hover`) are not wrapped in `@media (hover: hover) and (pointer: fine)`, causing sticky hover lift on touch devices (`server/public/index.html:161, 180, 254, 425, 497, 606`).
3. `@media (prefers-reduced-motion: reduce)` nukes all transitions (`* { transition: none !important; }`, `server/public/index.html:676-679`), eliminating useful opacity/color state feedback.
4. Streaming unconditionally forces `streamEl.scrollTop = streamEl.scrollHeight` on every NDJSON chunk (`server/public/index.html:1448`), ripping scroll control away when a user reads earlier details.

## Target

1. Remove `backdrop-filter: blur(...)` from `.topbar`; use solid `#FFFFFF` / `rgba(255,255,255,0.98)` with a crisp `1px solid var(--border)` divider.
2. Wrap all `:hover` style changes inside `@media (hover: hover) and (pointer: fine) { ... }`.
3. Under `@media (prefers-reduced-motion: reduce)`, disable transform movement and spinner rotation while keeping `opacity` and `background-color` transitions at `150ms ease`.
4. Add a `shouldAutoScroll` guard (`streamEl.scrollHeight - streamEl.scrollTop - streamEl.clientHeight <= 80`) and a lightweight `opacity`-only structural skeleton placeholder while waiting for the first card.

```css
@media (prefers-reduced-motion: reduce) {
  .spin { animation: none; }
  .drawer, .card-enter, .toast, .btn-pressable:active {
    transform: none !important;
  }
  .drawer, .drawer-backdrop, .card-enter, .toast {
    transition-property: opacity, background-color, border-color !important;
    transition-duration: 150ms !important;
  }
}
```

## Repo conventions to follow

- Respect CSP headers in `server/src/app.js:25-28` (`default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'`).
- Preserve `.thought-chain`, `escapeHtml`, and `/api/agent/chat` markers asserted by `server/tests/test_suite.js:204-205`.

## Steps

1. Remove `backdrop-filter` from `.topbar`.
2. Move every `:hover` rule into `@media (hover: hover) and (pointer: fine)` blocks in both `server/public/index.html` and `server/src/mcp/uiCards.js`.
3. Replace `* { transition: none !important; }` with movement-only reduced-motion overrides that preserve opacity/color feedback.
4. Implement sticky-bottom scroll tracking (`isNearBottom`) and an `opacity`-only pulsing skeleton card during tool execution.

## Boundaries

- Do NOT add `will-change` globally or speculatively to static containers.
- Do NOT drive layout/scroll animations via `setInterval` or per-frame React/DOM layout reads.

## Verification

- **Mechanical**: `cd server && npm test && npm run benchmark` passes 100%; Playwright tests scroll stability and reduced-motion emulation (`page.emulate_media(reduced_motion="reduce")`).
- **Feel check**: Enable `prefers-reduced-motion: reduce` in DevTools Rendering panel — drawer fades cleanly in 150ms without sliding; during stream, scroll up 120px and confirm viewport is never yanked back down.
- **Done when**: Zero layout-property transitions, zero touch hover stickiness, gentle reduced-motion fade verified, and streaming scroll stays under user control.
