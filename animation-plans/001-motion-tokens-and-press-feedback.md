# 001 — Introduce shared motion tokens and tactile press feedback

- **Status**: DONE
- **Commit**: `a4fd601`
- **Severity**: HIGH
- **Category**: Easing & duration / Physicality & origin / Cohesion & tokens
- **Estimated scope**: 2 files (`server/public/index.html`, `server/src/mcp/uiCards.js`)

## Problem

Interactive controls across `server/public/index.html` rely on un-tokenized default CSS `ease` curves with no tactile press feedback (`:active`), making frequent mobile taps feel lifeless and inconsistent:

```css
/* server/public/index.html:158 — current */
.pet-capsule { transition: background-color 150ms, border-color 150ms; }
/* server/public/index.html:252 — current */
.prompt-btn { transition: background-color 150ms, border-color 150ms, transform 150ms; }
/* server/public/index.html:578 — current */
.send-btn { transition: background-color 150ms; }
```

In `server/src/mcp/uiCards.js:43-45`, buttons have no press transitions at all.

## Target

Define shared tokens in `:root` and apply explicit composite-friendly transitions (`transform`, `opacity`, `background-color`, `border-color`) — never `transition: all` — with subtle press feedback (`scale(0.97)`):

```css
:root {
  --ease-out: cubic-bezier(0.23, 1, 0.32, 1);
  --ease-in-out: cubic-bezier(0.77, 0, 0.175, 1);
  --ease-drawer: cubic-bezier(0.32, 0.72, 0, 1);
  --dur-press: 140ms;
  --dur-ui: 200ms;
  --dur-drawer: 320ms;
}

.btn-pressable {
  transition: transform var(--dur-press) var(--ease-out),
              background-color var(--dur-press) ease,
              border-color var(--dur-press) ease;
}
.btn-pressable:active:not(:disabled) {
  transform: scale(0.97);
}
```

## Repo conventions to follow

- Single-file CSS tokens live in `:root` inside `server/public/index.html` and inline `<style>` blocks in `server/src/mcp/uiCards.js`.
- Never add external CSS libraries; keep strict CSP compatibility (`style-src 'self' 'unsafe-inline'`).

## Steps

1. Add `--ease-out`, `--ease-in-out`, `--ease-drawer`, `--dur-press`, `--dur-ui`, `--dur-drawer` to `:root` in `server/public/index.html` and both HTML templates in `server/src/mcp/uiCards.js`.
2. Replace bare `150ms` transitions on all buttons, chips, prompt rows, send button, and capsule controls with explicit property lists using `var(--ease-out)` and `ease` for color changes.
3. Add `:active:not(:disabled) { transform: scale(0.97); }` (and `scale(0.985)` for full-width list rows) so taps feel responsive without exaggerating movement.

## Boundaries

- Do NOT introduce `transition: all` anywhere.
- Do NOT animate `width`, `height`, `padding`, `margin`, `top`, `left`, or `box-shadow`.
- Do NOT add external dependencies.

## Verification

- **Mechanical**: `cd server && npm test` passes 100%; grep confirms zero occurrences of `transition:\s*all` or `ease-in\b`.
- **Feel check**: Tap send button, quick-prompt rows, clarification chips, and card action buttons at 10% playback speed in DevTools Animations panel — press scales down briskly (`140ms`) and releases smoothly without overshoot or lag.
- **Done when**: Every primary/secondary button responds within 140ms with `scale(0.97)` and uses shared `:root` tokens.
