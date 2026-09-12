# Updates and presets

Use this route for upstream component updates or preset changes. Use the target package's runner; commands below show shadcn arguments. Consult [CLI](cli.md) or command help for available options.

## Updating components

Preview affected files with `add <component> --dry-run` and compare changes with `add <component> --diff <file>`. Read local modifications before applying upstream changes. Merge updates while preserving custom behavior; do not treat a request to update as permission to discard local work.

Use the CLI to resolve registry content. If it fails, diagnose the failure rather than silently substituting an unrelated upstream file. An explicitly authorized replacement can use `--overwrite` without asking again. If the proposed update would discard customizations outside that authorization, prepare the concrete diff and ask about that loss before applying it.

## Switching presets

Inspect the current configuration and local customizations. Honor an existing overwrite, merge, or preserve choice. When the request leaves a material tradeoff unresolved, explain the affected files and ask before discarding local changes.

- Replace components when that replacement is authorized.
- Merge when customized behavior must survive the new preset.
- Leave component files in place when only configuration and theme changes are intended; this can leave their appearance inconsistent with the new preset.

Use the [preset commands](cli.md#switching-presets) for the chosen route. Preview configuration and CSS changes as well as component changes: preserving component files does not mean configuration and CSS are untouched. Pass preset codes to the CLI as opaque values. Use the actual project directory; preserve the configured primitive base in any temporary comparison project.
