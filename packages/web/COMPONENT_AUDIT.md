# Component upstream audit

Updated 2026-09-18. Scope: installed shadcn and Better Auth UI components, application callers, and global overrides. Landing is the only appearance-override exception.

## Sources

The configured Radix Luma style, Zinc base, Lucide icons, Vite aliases, and compiled `cn` integration are retained. Registry output was resolved using shadcn CLI 4.21.0 in a clean comparison project with matching configuration.

- `https://ui.shadcn.com/r/styles/radix-luma/{name}.json`
- `https://better-auth-ui.com/r/radix-luma/{name}.json`
- Better Auth UI entry items: `auth`, `settings`, `user-view`, `delete-user`, `theme`, including transitive files.
- Dependencies: Better Auth UI core/react 1.7.26, shadcn 4.21.0, @shadcn/react 0.3.1, @base-ui/react 1.8.0, React/react-dom 19.2.8.

## Registry inventory

The refresh covers 90 files: 45 UI, 39 auth, five auth helpers, and `use-mobile.ts`. The existing `lib/utils.ts` integration remains application-owned. Imports, formatting, and client directives are normalized for Vite. Of these, 77 match upstream after normalization; 13 retain the adaptations below.

- `src/components/auth/additional-field.tsx`
- `src/components/auth/auth-form.tsx`
- `src/components/auth/auth-provider.tsx`
- `src/components/auth/auth-redirect.tsx`
- `src/components/auth/auth-result.tsx`
- `src/components/auth/auth.tsx`
- `src/components/auth/delete-user/danger-zone.tsx`
- `src/components/auth/delete-user/delete-account.tsx`
- `src/components/auth/error-toaster.tsx`
- `src/components/auth/forgot-password.tsx`
- `src/components/auth/last-login-method/last-used-badge.tsx`
- `src/components/auth/open-email-button.tsx`
- `src/components/auth/password-strength-meter.tsx`
- `src/components/auth/provider-button.tsx`
- `src/components/auth/provider-buttons.tsx`
- `src/components/auth/reauthentication.tsx`
- `src/components/auth/reset-link-sent.tsx`
- `src/components/auth/reset-password.tsx`
- `src/components/auth/settings/account/account-settings.tsx`
- `src/components/auth/settings/account/change-avatar.tsx`
- `src/components/auth/settings/account/change-email.tsx`
- `src/components/auth/settings/account/user-profile.tsx`
- `src/components/auth/settings/security/active-session.tsx`
- `src/components/auth/settings/security/active-sessions.tsx`
- `src/components/auth/settings/security/change-password.tsx`
- `src/components/auth/settings/security/linked-account.tsx`
- `src/components/auth/settings/security/linked-accounts.tsx`
- `src/components/auth/settings/security/security-settings.tsx`
- `src/components/auth/settings/security/session-actions.tsx`
- `src/components/auth/settings/settings.tsx`
- `src/components/auth/sign-in.tsx`
- `src/components/auth/sign-out.tsx`
- `src/components/auth/sign-up.tsx`
- `src/components/auth/theme/appearance.tsx`
- `src/components/auth/theme/theme-toggle-item.tsx`
- `src/components/auth/use-is-hydrated.ts`
- `src/components/auth/user/user-avatar.tsx`
- `src/components/auth/user/user-view.tsx`
- `src/components/auth/verify-email.tsx`
- `src/components/ui/alert-dialog.tsx`
- `src/components/ui/alert.tsx`
- `src/components/ui/avatar.tsx`
- `src/components/ui/badge.tsx`
- `src/components/ui/breadcrumb.tsx`
- `src/components/ui/bubble.tsx`
- `src/components/ui/button.tsx`
- `src/components/ui/calendar.tsx`
- `src/components/ui/card.tsx`
- `src/components/ui/chart.tsx`
- `src/components/ui/checkbox.tsx`
- `src/components/ui/collapsible.tsx`
- `src/components/ui/combobox.tsx`
- `src/components/ui/command.tsx`
- `src/components/ui/dialog.tsx`
- `src/components/ui/drawer.tsx`
- `src/components/ui/dropdown-menu.tsx`
- `src/components/ui/empty.tsx`
- `src/components/ui/field.tsx`
- `src/components/ui/input-group.tsx`
- `src/components/ui/input-otp.tsx`
- `src/components/ui/input.tsx`
- `src/components/ui/item.tsx`
- `src/components/ui/label.tsx`
- `src/components/ui/marker.tsx`
- `src/components/ui/message-scroller.tsx`
- `src/components/ui/message.tsx`
- `src/components/ui/popover.tsx`
- `src/components/ui/radio-group.tsx`
- `src/components/ui/resizable.tsx`
- `src/components/ui/select.tsx`
- `src/components/ui/separator.tsx`
- `src/components/ui/sheet.tsx`
- `src/components/ui/sidebar.tsx`
- `src/components/ui/skeleton.tsx`
- `src/components/ui/slider.tsx`
- `src/components/ui/sonner.tsx`
- `src/components/ui/spinner.tsx`
- `src/components/ui/switch.tsx`
- `src/components/ui/table.tsx`
- `src/components/ui/tabs.tsx`
- `src/components/ui/textarea.tsx`
- `src/components/ui/toggle-group.tsx`
- `src/components/ui/toggle.tsx`
- `src/components/ui/tooltip.tsx`
- `src/hooks/use-mobile.ts`
- `src/lib/auth/auth-plugin.ts`
- `src/lib/auth/delete-user-plugin.ts`
- `src/lib/auth/theme-plugin.ts`
- `src/lib/auth/two-factor-methods.ts`
- `src/lib/auth/use-sign-in-continuation.ts`

## Retained adaptations

| File | Reason |
| --- | --- |
| `auth/auth-redirect.tsx` | Preserve profile onboarding and redirect resolution. |
| `auth/auth-result.tsx` | Use a semantic warning-color token instead of raw amber. |
| `auth/error-toaster.tsx` | Preserve account-enumeration-safe signup errors. |
| `auth/open-email-button.tsx` | Memoize provider lookup and retain scanning-safe QR tokens. |
| `auth/settings/account/change-avatar.tsx` | Preserve image upload, crop, removal, and query refresh with upstream trigger styles. |
| `auth/settings/account/user-profile.tsx` | Read session username, invalidate profile queries, and preserve edits across unchanged refetches. |
| `auth/settings/settings.tsx` | Keep organization settings and horizontal navigation scrolling. |
| `auth/sign-up.tsx` | Preserve redirect callback and pending submission state. |
| `auth/verify-email.tsx` | Preserve privacy-safe copy and redirect-aware sign-in link. |
| `ui/sidebar.tsx` | Preserve the close-mobile-sidebar API. |
| `ui/sonner.tsx` | Use Yello's Vite theme provider. |
| `lib/auth/two-factor-methods.ts` | Preserve validated MFA method parsing. |
| `lib/auth/use-sign-in-continuation.ts` | Preserve result parsing, MFA, onboarding, and destination routing. |

The root AuthProvider configures credential-only signup and profile-only username collection. Reauthentication now follows upstream sign-out then sign-in. Superseded input validation, password visibility, inline fresh-session prompt, and fixed-palette theme-preview files are removed.

## Application compositions and styling

Feature directories and shell components consume the refreshed primitives while retaining application behavior. Local TanStack data-table compositions, code rendering, theme provider, virtual lists, image editor, motion, and CLI setup are not direct registry replacement targets. Unmounted dashboard/login examples remain and use the refreshed primitives.

Setup copy controls now compose upstream `Item` rather than a custom Button size. Agent-dialog scrolling and dashboard width containment are owned by their layout callers. Data-table button restyles were removed.

The product theme is defined once in `:root` and `.dark`; route-specific token copies no longer shadow theme edits. Non-landing component shadows, translucency, blur, tab backgrounds, button typography/sizing, autofill paint overrides, and empty-state fills were removed. Existing product colors, fonts, layout constraints, and landing treatment are retained.

Lint exceptions are limited to explicit registry files and upstream implementation idioms. Application compositions retain strict no-restyle checks, and raw color enforcement stays enabled.

## Validation

The implementation passed frozen-lockfile installation, web typecheck, lint, formatting, all 620 tests across 88 files in the shared working tree, and the production package build. The isolated commit also passed all 610 tests across 88 files, excluding concurrent billing edits. Tests cover auth, onboarding, CLI continuation, profile editing, avatar handling, dialogs, and reauthentication.

In-app browser checks verified root-token propagation to controls, dialogs, menus, and toasts; Escape dismissal and trigger focus; light controls and signup at 375 px width. Desktop auth and landing were also inspected. Temporary fixtures were removed. Authenticated settings were covered by component tests rather than live account mutations. No release or deployment was performed.

## MCP consent addition, 2026-10-07

The consent page uses standard Accordion, Badge, Field, Alert, Card, Button, and Combobox compositions. Permission groups no longer reshape ghost buttons into headers. The actor recap uses responsive Fields, whose titles and descriptions can show the full identity without overriding Item truncation.

`ui/accordion.tsx` was installed from the configured Radix Luma registry. Its shared implementation retains the preset and corrects three integration issues: use Radix's `data-state` attributes, restore the standard theme focus border/ring, and leave content at its natural height after responsive reflow. Focus and natural sizing follow the [standard shadcn implementation](https://github.com/shadcn-ui/ui/blob/main/apps/v4/registry/new-york-v4/ui/accordion.tsx); [Radix documents the state attributes](https://www.radix-ui.com/primitives/docs/components/accordion). No consent caller overrides the Accordion, Button, or Checkbox appearance.

Rendered checks cover expanded and collapsed groups, keyboard focus/navigation, resizing an open panel, 100-character names, and 32-character handles at 320 px. Synthetic preview data is separate from real OAuth or tool acceptance evidence.
