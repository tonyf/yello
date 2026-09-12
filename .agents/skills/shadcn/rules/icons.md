# Icons

Use the project's configured icon library and existing imports. Check installed component CSS before assuming support for icon attributes or sizing conventions.

Where supported, `data-icon="inline-start"` or `data-icon="inline-end"` lets buttons manage icon spacing. Prefer component sizing defaults; use explicit sizing when the requested design or local implementation needs it.

Give icon-only controls an accessible name, such as `aria-label="Search"`. Decorative icons should not duplicate the control's spoken label.

Prefer passing icon components directly for local composition. A typed lookup is appropriate when serializable data or an existing API uses string keys; handle unknown keys rather than assuming every value resolves.
