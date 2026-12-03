# 002 — Replace teleporting drawer, card mounts, and toasts with interruptible transitions

- **Status**: DONE
- **Commit**: `a4fd601`
- **Severity**: HIGH
- **Category**: Interruptibility / Physicality & origin
- **Estimated scope**: 1 file (`server/public/index.html`)

## Problem

1. The profile/history drawer switches via `.hidden { display: none !important; }` (`server/public/index.html:618, 672, 1036-1046`), teleporting onto and off screen with zero continuity and no interruptibility.
2. Assistant cards and clarification boxes append directly to the DOM (`server/public/index.html:1229-1373`) with no spatial arrival, while native `alert()`/`prompt()`/`confirm()` block the UI instead of interruptible in-app sheets and toasts.

```css
/* server/public/index.html:610-629 — current */
.drawer-backdrop { position: fixed; inset: 0; background: rgba(15, 23, 42, 0.42); z-index: 120; display: flex; justify-content: flex-end; }
.drawer-backdrop.hidden { display: none; }
```

## Target

1. Drawer uses `opacity` + `visibility` on backdrop and `transform` (`translateY(100%)` mobile bottom sheet; `translateX(100%)` desktop right sheet) with `--ease-drawer: cubic-bezier(0.32, 0.72, 0, 1)` at `320ms`. Toggling `.is-open` mid-flight smoothly reverses from the current interpolated transform.
2. Card / message arrivals use a transition (`opacity: 0; transform: translateY(8px) scale(0.985)` → `opacity: 1; transform: none`, `220ms var(--ease-out)`), never `scale(0)` and never non-interruptible `@keyframes` on rapidly triggered toasts.
3. Inline barcode drawer and bottom toast use transition-driven `opacity` + `transform: translateY(...)` states.

```css
.drawer-backdrop {
  position: fixed;
  inset: 0;
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  transition: opacity 240ms var(--ease-out), visibility 0s linear 240ms;
}
.drawer-backdrop.is-open {
  opacity: 1;
  visibility: visible;
  pointer-events: auto;
  transition: opacity 240ms var(--ease-out), visibility 0s linear 0s;
}
.drawer {
  transform: translateY(100%);
  transition: transform 320ms var(--ease-drawer);
}
.drawer-backdrop.is-open .drawer {
  transform: translateY(0);
}
@media (min-width: 640px) {
  .drawer { transform: translateX(100%); }
}
```

## Repo conventions to follow

- Pure CSS transitions toggled via `.is-open` / `data-entered="true"` inside `server/public/index.html`.
- Drawer accessibility: `aria-hidden` toggled with `.is-open`, close on backdrop click and `Escape`.

## Steps

1. Refactor `.drawer-backdrop` and `.drawer` from `.hidden` display toggling to `.is-open` opacity/transform transitions with mobile bottom-sheet geometry (`< 640px`) and desktop side-sheet geometry (`>= 640px`).
2. Add card arrival transition (`data-entered="true"` set via `requestAnimationFrame`) starting from `opacity: 0; transform: translateY(8px) scale(0.985)` (never `scale(0)`).
3. Replace native `prompt`/`alert`/`confirm` with an interruptible transition-driven inline barcode bar, inline two-step delete button, and bottom floating toast (`transform: translateY(12px) scale(0.97)` → `translateY(0) scale(1)`, `220ms var(--ease-out)`).

## Boundaries

- Do NOT use `@keyframes` for toast or drawer open/close.
- Do NOT animate `max-height` or `height` for layout transitions.

## Verification

- **Mechanical**: Playwright opens/closes drawer at 390×844 and 1280×800, verifies zero horizontal overflow and clean `aria-hidden` state.
- **Feel check**: Rapidly open and close the drawer mid-transition — it reverses smoothly from current position instead of jumping to start.
- **Done when**: Zero native browser `prompt/alert/confirm` remain, and drawer/toast/cards animate cleanly via `transform` and `opacity`.
