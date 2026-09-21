# UI conformance rules (shadcn/ui)

Source of truth: [ui.shadcn.com/llms.txt](https://ui.shadcn.com/llms.txt) is an
index only. Canonical composition for each component comes from its doc page
(`https://ui.shadcn.com/docs/components/<name>`, Composition + Usage sections),
cross-checked against our installed source in `src/components/ui/`
(`components.json`: `radix-luma` style, Lucide icons, `@/components/ui` alias).

Reference implementations in this repo: `src/components/section-cards.tsx`
(Card), `src/components/billing/billing-scope-card.tsx` (Card),
`src/components/connections/add-connection-dialog.tsx` (Dialog + Card profile).

Run the automated gate: `bun run scripts/check-ui-conformance.ts`
(heuristic — flags candidates; a human confirms semantics).

## Global rules

- **G1 — Import from registry, don't reinvent.** If a pattern exists in
  `src/components/ui/` (button, badge, field, item, empty, input-group…), use
  it. No raw `<button>`, `<input>`, custom toast, or custom tooltip.
- **G2 — Variants via props, not ad-hoc classes.** `variant=` / `size=` props
  over hard-coded colors. No `bg-green-50`-style one-offs unless it's a
  documented "custom colors" example (badge, alert).
- **G3 — Icons: Lucide + `data-icon`.** Icons inside Button/Badge/InputGroup
  get `data-icon="inline-start" | "inline-end"`. Spinners in buttons/badges too.
- **G4 — Providers mounted once.** Exactly one `TooltipProvider` and one
  `Toaster`/`Sonner` at the app root.
- **G5 — No blind Base-UI pasting.** Our primitives are Radix-based
  (`radix-luma`). Check local source before using Base-UI-only APIs from docs
  examples (`render` prop, combobox object-item shapes).

## Card

Canonical composition (`/docs/components/card`):

```
Card
├── CardHeader
│   ├── CardTitle
│   ├── CardDescription
│   └── CardAction      ← header actions only
├── CardContent
└── CardFooter          ← footer actions only
```

- **R-CARD-1 — Standalone buttons live in `CardAction` or `CardFooter`.**
  Navigation buttons, accept/decline, back/continue, recovery actions: never
  loose in `CardContent`, `CardHeader`, or bare under `Card`. "Owns its submit"
  is defined by form ownership, not by containment in `CardContent`: a button
  is exempt when a `<form>` (or dotted form component such as
  `form.AppForm`) is an ancestor — this covers forms that wrap a whole Card
  as well as forms inside `CardContent`. Exemptions (also encoded in the gate
  script): form-owned submits (including custom submit components such as
  `form.AuthFormSubmitButton`, which the gate cannot see and a human must
  confirm); social provider groups (`ProviderButtons` — each button submits
  an auth request and upstream renders them inline); row-action buttons inside
  `TableCell` (R-TBL-1); icon-only (`size="icon-*") row/header affordances;
  buttons owned by `AlertAction` (R-ALERT-1).
- **R-CARD-1b — `CardFooter` owns its spacing.** The repo's `shadcn/no-restyle`
  lint (`allow: ["layout"]`, no `gap-*`/`space-*` contract for footer) forbids
  `gap-*` on `CardFooter` itself. Stack or separate footer buttons with a plain
  wrapper div (`<div className="flex gap-2">`, `<div className="grid w-full
  gap-2">`); `justify-*`/`flex-wrap` on the footer are fine.
- **R-CARD-2 — Header order.** `CardTitle` → `CardDescription` → `CardAction`.
  `CardAction` is a sibling of title/description inside `CardHeader`.
- **R-CARD-3 — One header, one content, one footer.** Don't stack multiple
  `CardContent`s or `CardFooter`s; compose inside one.
- **R-CARD-4 — Size + spacing tokens.** Dense cards use `size="sm"`, not manual
  padding. Edge-to-edge content uses `-mx-(--card-spacing)` (and
  `-mb-(--card-spacing)` above a footer), not negative pixel margins.
- **R-CARD-5 — Image placement.** Cover image goes *before* `CardHeader` as
  first child (our `card.tsx` styles rely on `has-[>img:first-child]`).

## Overlays & dialogs

- **R-DLG-1 — Dialog:** `Dialog > DialogTrigger + DialogContent >
  DialogHeader > (DialogTitle + DialogDescription) + DialogFooter`. Actions in
  `DialogFooter`. No-X: `showCloseButton={false}`; custom-X: replace the
  control. Never omit `DialogTitle` (a11y).
- **R-ADLG-1 — AlertDialog** (confirmations/destructive):
  `AlertDialogContent > AlertDialogHeader > (AlertDialogMedia? +
  AlertDialogTitle + AlertDialogDescription) + AlertDialogFooter >
  (AlertDialogCancel + AlertDialogAction)`. Destructive confirms use
  `AlertDialogAction`; `size="sm"` for small confirms; icon via
  `AlertDialogMedia`, not a hand-rolled div.
- **R-SHEET-1 — Sheet:** same header/footer skeleton as Dialog; position via
  `side=` on `SheetContent` (`top|right|bottom|left`).
- **R-DRAW-1 — Drawer:** content sizes itself; customize with `h-*`/`max-h-*`
  (vertical) or `w-*` (side) + `data-[swipe-axis=*]` variants. Scrollable
  region = `flex-1 overflow-y-auto` div between header and footer — never
  `h-full`. Direction via `swipeDirection`, handle via `showSwipeHandle`.
- **R-POP-1 — Popover:** `Popover > PopoverTrigger + PopoverContent`.
  Alignment via `align=` on content. Forms inside use `Field` components.
- **R-TOOL-1 — Tooltip:** `Tooltip > TooltipTrigger + TooltipContent`.
  Disabled buttons get wrapped in a `<span>`.
- **R-MENU-1 — Dropdown/Command:** menu entries are menu items, not
  buttons-in-menu. Command palette = `Command > CommandInput + CommandList >
  (CommandEmpty + CommandGroup > CommandItem + CommandSeparator)`.

## Forms

Canonical Field anatomy (`/docs/components/field`):

```
Field
├── FieldLabel (htmlFor=…)
├── Input | Textarea | Select | Switch | Checkbox | RadioGroupItem | Slider…
├── FieldDescription
└── FieldError
Groups: FieldGroup (+ FieldSeparator), FieldSet > FieldLegend + FieldDescription + FieldGroup
```

- **R-FORM-1 — Every control gets a Field.** Raw `<label>` + `<input>` pairs
  are a violation; wrap in `Field` with `FieldLabel`/`FieldDescription`/
  `FieldError`.
- **R-FORM-2 — Grouping.** Related fields → `FieldGroup`; semantic group with
  legend → `FieldSet + FieldLegend`; splits → `FieldSeparator`. Don't use
  Card/Separator as a form-group substitute.
- **R-FORM-3 — Choice cards, not custom cards.** Selectable cards = `FieldLabel`
  wrapping `Field` + `RadioItem`/`Checkbox`/`Switch`. Don't build with Card +
  onClick.
- **R-FORM-4 — Invalid state is two-sided.** `aria-invalid` on the control +
  `data-invalid` on the `Field`.
- **R-FORM-5 — Right control for the job.** `InputGroup` for adorned inputs
  (addon *after* input in DOM + `align=` for visual placement); `Combobox` for
  searchable select (single = `ComboboxInput`, multi = `multiple` +
  `ComboboxChips`); `Select` for plain dropdowns (groups via
  `SelectGroup/Label/Separator`).
- **R-FORM-6 — Choice controls are always labelled.** `Switch`/`Checkbox` pair
  with `FieldLabel` (or `Label htmlFor=`); each `RadioGroup` item gets a
  `Label`; disabled group = `disabled` on group + `data-disabled` on Field.

## Layout & navigation

- **R-TABS-1:** `Tabs > TabsList > TabsTrigger… + TabsContent…`. Line style =
  `variant="line"` on `TabsList`; vertical = `orientation="vertical"`. Keep
  panels mounted; don't conditionally remove `TabsContent`.
- **R-SIDE-1:** `SidebarProvider > Sidebar > (SidebarHeader + SidebarContent >
  SidebarGroup > … + SidebarFooter) + SidebarRail + SidebarInset +
  SidebarTrigger`. Header = branding/switcher (sticky top); Footer =
  user/settings (sticky bottom); nav = `SidebarMenu*` inside groups.
- **R-SEP-1 / R-RES-1:** `Separator` is visual division only (form splits =
  `FieldSeparator`); `Resizable` panels stay in resizable layouts.

## Feedback & status

- **R-ALERT-1:** `Alert > icon + AlertTitle + AlertDescription (+ AlertAction)`.
  A *single compact* action button goes in `AlertAction` (which is absolutely
  positioned, single-action by design). *Stacked or multiple* action buttons
  stay in `AlertDescription` with `flex flex-col items-start` — do not force
  them into `AlertAction` (it clips). `variant="destructive"` for errors.
- **R-BADGE-1:** Status/counts only, never as button or heading.
  Icons/spinners inside need `data-icon`.
- **R-EMPTY-1:** Empty states = `Empty > EmptyHeader > (EmptyMedia +
  EmptyTitle + EmptyDescription) + EmptyContent`. Actions/search go in
  `EmptyContent`. Don't hand-roll centered-div empty states
  (`page-empty.tsx` should wrap/extend this).
- **R-LOAD-1:** Loading = `Skeleton` (placeholders) or `Spinner`
  (in-button/inline); toasts via `toast.add({title, description})` /
  `toast.promise`, types `success|info|warning|error|loading`, actions via
  `actionProps` — not custom divs.

## Display & data

- **R-AV-1:** `Avatar > AvatarImage + AvatarFallback (+ AvatarBadge)`; groups
  via `AvatarGroup + AvatarGroupCount`. Status dot = `AvatarBadge`, not an
  absolutely-positioned div.
- **R-TBL-1:** `Table > TableCaption? + TableHeader > TableRow > TableHead +
  TableBody > TableRow > TableCell + TableFooter?`. Row actions = `DropdownMenu`
  in last cell. Sorting/filtering/pagination/selection = Data Table pattern on
  `Table` (+ `@tanstack/react-table`); extract to a reusable component if used
  twice.
- **R-ITEM-1 — Item vs Field vs Card (new code; existing Card-per-row lists are
  grandfathered pending migration).** `Field` = form input row; `Item` =
  display row (`ItemGroup > Item > ItemMedia + ItemContent > ItemTitle +
  ItemDescription + ItemActions + ItemFooter`); `Card` = container. Link rows
  use the `render={<a>}` pattern.
- **R-TOG-1:** Single on/off = `Toggle`; grouped exclusive/multiple =
  `ToggleGroup`. Don't hand-roll `aria-pressed` buttons.

## Enforcement

1. `bun run scripts/check-ui-conformance.ts` gates the automatable subset
   (R-CARD-1 on literal `<Button>`/`*Button(s)` components; R-DLG-1/R-ADLG-1/
   R-SHEET-1/R-DRAW-1/R-ALERT-1/G1 advisory). Custom submit components,
   render-prop actions, and template-literal edge cases are out of the gate's
   scope — see its header comment.
2. Everything else is PR-review checklist against this doc.
