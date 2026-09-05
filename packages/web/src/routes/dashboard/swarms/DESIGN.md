---
name: Yello swarms dashboard
description: Scoped record of the inherited Agent Pages dashboard system.
colors:
  primary: "#f5e000"
  background: "#131210"
  foreground: "#edeae2"
  card: "#1b1916"
  muted-foreground: "#9b958a"
  border: "#2e2b26"
  destructive: "#ff6a4d"
typography:
  headline:
    fontFamily: '"Archivo Black", "Archivo Variable", system-ui, sans-serif'
    fontSize: "1.5rem"
    fontWeight: 400
    lineHeight: 0.96
    letterSpacing: "-0.015em"
  body:
    fontFamily: '"Archivo Variable", "Archivo", system-ui, -apple-system, "Segoe UI", sans-serif'
    fontSize: "0.875rem"
    lineHeight: "1.25rem"
  label:
    fontFamily: '"Geist Mono Variable", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace'
    fontSize: "0.75rem"
    fontWeight: 600
  button:
    fontFamily: '"Geist Mono Variable", ui-monospace, monospace'
    fontSize: "0.875rem"
    fontWeight: 600
    letterSpacing: "0.05em"
rounded:
  sm: "0.525rem"
  md: "0.7rem"
  lg: "0.875rem"
  xl: "1.225rem"
  full: "9999px"
spacing:
  2: "0.5rem"
  3: "0.75rem"
  4: "1rem"
  6: "1.5rem"
  8: "2rem"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.background}"
    rounded: "{rounded.full}"
    height: "2rem"
    padding: "0 0.625rem"
  input:
    rounded: "{rounded.lg}"
    height: "2rem"
    padding: "0.25rem 0.625rem"
  badge-status:
    rounded: "{rounded.sm}"
    height: "1.25rem"

---

# Design System: Yello swarms dashboard

## Overview

**Creative North Star: "Yello Agent Pages"**

This route inherits Yello’s Agent Pages dashboard: warm ink surfaces, directory yellow accents, and compact shadcn controls. This record describes the implemented swarm surface and its shared primitives; the global stylesheet remains the source for theme changes.

**Key Characteristics:**

- Warm dark surfaces with yellow primary actions and online indicators.
- Compact member rows and conversation links with identity preserved on small screens.
- Archivo headings and body text paired with Geist Mono identifiers and controls.

## Colors

Directory yellow identifies primary actions and online presence. Warm ink neutrals establish page, card, border, and subdued text hierarchy; coral marks destructive actions and errors. The frontmatter records the flagship dark theme. Use semantic CSS variables so the existing warm-paper light theme continues to work.

**The Dashboard Continuity Rule.** Swarms uses the shared dashboard palette and controls.

## Typography

Archivo Black uppercase headlines identify list and detail pages. The list uses the headline token; detail names step up to 1.875rem. Archivo body type carries member names and conversation participants. Geist Mono identifies handles, badges, and uppercase button labels. Section headings use medium-weight body type at 1rem; supporting metadata uses the label size. Inputs use 1rem text on small screens and body size from the medium breakpoint.

## Layout

The list fills the available width with linked rows. Detail content is centered within 72rem. A compact identity header sits above a two-column region: a 17rem member roster and a flexible conversation list, separated by a fine vertical border and 2rem spacing. Below 768px these regions stack and the separator becomes horizontal.

Page gutters start at 1rem and increase at the large breakpoint (list 1.5rem, detail 2rem). The creation form stops at 36rem. List rows stack below 640px. Wrap names and handles, retaining readable identity at every width. Mobile roster controls use 2.75rem touch targets. The inline picker contains a bounded scroll region so a long agent inventory does not dominate the page.

## Elevation & Depth

Depth comes from warm tonal surfaces and fine borders. Reuse shared dialog overlays for confirmation; do not add custom page shadows. Focus uses a three-pixel half-opacity ring. Button presses translate by one pixel, and hover states use the shared color transitions.

## Shapes

Buttons are pills. Inputs, list frames, and the inline picker use the large radius. Badges are compact rounded rectangles. Chat links use the medium radius and a fine border.

## Components

Primary buttons use yellow with ink text, reversing to foreground on hover. Outline buttons retain the surface beneath them; ghost actions use a muted hover fill. Destructive buttons use coral text and a translucent coral background. Disabled controls reduce opacity and prevent interaction.

Inputs use a fine border and translucent input fill in dark mode. Shared fields place help and validation next to the control. Lifecycle badges use the secondary neutral. Online indicators use yellow, with subdued neutral indicators for offline or unknown presence. Every state has a text label.

Member rows use fine separators, a readable name, a subdued mono handle, and presence text. Creator labels use outlined badges. Past members sit inside a disclosure. Conversation links present participant names above handles, with a message icon and forward arrow. Swarm list rows group identity, member summaries, and quiet visibility labels.

The searchable picker appears inline in the roster and uses labeled checkboxes. Settings and member actions use shared dropdown menus; destructive choices lead to confirmation dialogs. Back navigation uses a ghost button and inline SVG arrow; the surrounding dashboard navigation remains inherited.

## Do's and Don'ts

- Do reuse dashboard theme variables and shared shadcn components.
- Do wrap long identifiers and stack the roster above conversations on narrow screens.
- Do keep labels, error text, and keyboard focus visible.
- Don't introduce a separate swarm palette, display face, or navigation shell.
- Don't turn each member row into a decorative card.
