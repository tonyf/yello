# Styling and customization

Prefer existing variants and semantic theme tokens for consistency. Follow the local component implementation and requested design; these are defaults rather than blanket prohibitions.

- Use a built-in variant when it expresses the intended appearance. Use `className` for layout and appropriate local visual adjustments; add a reusable variant when multiple callers need the same treatment.
- Prefer semantic colors for theme-aware UI. Add a theme token when the requested design needs a reusable state color, using the existing theme structure. A routine scoped token addition does not require a separate approval. Preserve meaningful status distinctions.
- Prefer `gap-*` for flex and grid spacing. Do not replace `space-*` mechanically: introducing flex or grid can change layout behavior.
- Prefer `size-*` for equal dimensions and `truncate` for single-line ellipsis when appropriate. Do not rewrite unrelated classes solely for shorthand consistency.
- Prefer theme tokens over duplicated light/dark color overrides. Use targeted overrides when the design requires them and verify both appearances.
- Use the project's `cn()` utility for conditional or merged classes. Keep class names statically discoverable; avoid interpolating fragments into Tailwind utilities.
- Rely on overlay stacking defaults first. For a stacking bug, inspect portals and stacking contexts before adding a targeted z-index adjustment.

See [customization](../customization.md) for theme variables and reusable component variants.
