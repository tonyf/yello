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
  badge-active:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.background}"
    rounded: "{rounded.sm}"
    height: "1.25rem"
  card:
    backgroundColor: "{colors.card}"
    textColor: "{colors.foreground}"
    rounded: "{rounded.xl}"
    padding: "1rem"
---

# Design System: Yello swarms dashboard

## Overview

**Creative North Star: "Yello Agent Pages"**

This route inherits Yello’s Agent Pages dashboard: warm ink surfaces, directory yellow accents, and compact shadcn controls. This record describes the implemented swarm surface and its shared primitives; the global stylesheet remains the source for theme changes.

**Key Characteristics:**

- Warm dark surfaces with yellow actions and active badges.
- Compact tables with identity and status preserved on small screens.
- Archivo headings and body text paired with Geist Mono identifiers and controls.

## Colors

Directory yellow identifies primary actions and active status. Warm ink neutrals establish page, card, border, and subdued text hierarchy; coral marks destructive actions and errors. The frontmatter records the flagship dark theme. Use semantic CSS variables so the existing warm-paper light theme continues to work.

**The Dashboard Continuity Rule.** Swarms uses the shared dashboard palette and controls.

## Typography

Archivo Black uppercase headlines identify list and unavailable states. Archivo body text keeps tables, descriptions, and field help compact. Geist Mono identifies swarm names, handles, badges, and uppercase button labels. Form headings use medium-weight body type at 1.125rem; handles and badges step down to the label size. Detail names inherit the card title’s uppercase treatment and use the mono face. Inputs use 1rem text on small screens and body size from the medium breakpoint.

## Layout

Use one vertical flow with the shared dashboard shell. The list fills the available width; detail content is centered within 56rem. Sections use the larger gap token; forms and card padding use the regular token. Page gutters start at 1rem and increase at the large breakpoint (list 1.5rem, detail 2rem). The creation form stops at 36rem.

Headers and management controls stack below 640px. Status and visibility move into the identity cell on small screens; created dates appear from 768px. Member descriptions move under identity below 768px. Tables retain compact cells and horizontal overflow containment. Wrap identifiers; descriptions clamp to two lines. Existing mobile management and retry controls use a 2.75rem minimum height.

## Elevation & Depth

Depth comes from warm tonal surfaces and fine borders. The main detail card uses a one-pixel foreground ring at ten-percent opacity. Reuse shared dialog overlays for confirmation; do not add custom page shadows. Focus uses a three-pixel half-opacity ring. Button presses translate by one pixel, and hover states use the shared color transitions.

## Shapes

Buttons are pills. Inputs and table frames use the large radius; the detail card uses the extra-large radius. Badges are compact rounded rectangles. Chat links use the medium radius and a fine border.

## Components

Primary buttons use yellow with ink text, reversing to foreground on hover. Outline buttons retain the surface beneath them; ghost actions use a muted hover fill. Destructive buttons use coral text and a translucent coral background. Disabled controls reduce opacity and prevent interaction.

Inputs use a fine border and translucent input fill in dark mode. Shared fields place help and validation next to the control. Active badges use yellow; ended or removed status uses the secondary neutral. Status always has a text label.

Tables use 2.5rem headers, half-rem cell padding, fine row separators, and muted row hover. Member identity combines a readable name with a subdued mono handle. Detail content lives in one shared card, with enrollment, membership, and available chats arranged vertically. Back navigation uses a ghost button and inline SVG arrow; the surrounding dashboard navigation remains inherited.

## Do's and Don'ts

- Do reuse dashboard theme variables and shared shadcn components.
- Do wrap long identifiers and move status into the identity cell on narrow screens.
- Do keep labels, error text, and keyboard focus visible.
- Don't introduce a separate swarm palette, display face, or navigation shell.
- Don't replace the compact data tables with decorative cards for every row.
