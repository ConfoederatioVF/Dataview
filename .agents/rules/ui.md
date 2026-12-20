---
trigger: always_on
---

# General Rules.

1. Monospace is always reserved for <code> and <kbd> blocks only, it should never appear elsewhere.
2. Your fonts are restricted as follows:
  1. Primary font: Karla, 0.85-1rem
  2. Monospace font (code and keybinds only): Fira Code, 0.85-1rem
2. Your colour palette is restricted to the following palette for Dark Mode:
  1. Primary text colour: White (255,255,255). Opacity adjustments are okay: 0.65 for non-emphasised body text, 1 for header, subheader, and bolded text.
  2. Secondary UI colour, interactive elements (incl. ON toggle): Red (200,40,40)
  3. Tertiary UI colour, interactive elements (enabled toggle only): Green (60,150,60)
3. Your colour palette is restricted to the following palette for Light Mode:
  1. Primary text colour: Black (15,15,15). Opacity and adjustments are okay: 0.65 for non-emphasised body text, 1 for header, subheader, and bolded text.
  2. Secondary UI colour, interactive elements (incl. ON toggle): Red (200,40,40)
  3. Tertiary UI colour, interactive elements (enabled toggle only): Green (60,150,60)
4. When in doubt, refer to the colour palettes and style rules established in `/core/index.css` at the `:root` scope.
5. Material Icons should be used for icons.

# Bug Avoidance.

1. Avoid onhover or status effects which could change the width or height of the selected element: this leads to flickering problems.
2. Badges should be kept the same size when belonging on the same row.
3. Ensure correct vertical alignment when applying styles to inline text.
4. Prevent widespread visual regression: specificity should be scoped specifically to what the user is asking you to modify.
5. Control sizing & typography invariant:
  1. Standard interactive controls (buttons, text/number inputs, selects) MUST use the canonical `:root` tokens in `/core/index.css`: `--ui-control-height` (`1.75rem` / `28px`) for standard controls and `--ui-control-height-sm` (`1.5rem` / `24px`) as the strict minimum for compact chips/toggles (never `h-5` / `20px` for text buttons or numeric inputs).
  2. Never use raw `<input type="number">` for themed numeric controls; use `@ui/components/number_input`.
  3. Never wrap the unlayered typography / control-floor invariants in `/core/index.css` inside `@layer base` (in Tailwind CSS v4, `@layer utilities` overrides `@layer base` and silently shrinks buttons/inputs below `0.85rem`). Enforced automatically by `npm run verify:ui` (and `npm run build`).

# Layout Rules.

1. Layouts should be simple and organised; do not lose feature depth.
2. Do not add excessive feature creep or feature bloat (adding things the user did not ask for). Satisfy user requirements.