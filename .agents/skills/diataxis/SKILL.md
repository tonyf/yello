---
name: diataxis
description: Plan, structure, and review documentation using Diátaxis only within packages/docs and packages/web/public/onboarding.md.
metadata: 
  version: 1.0.0
  author: arisng
paths:
  - packages/docs/**
  - packages/cli/skill/**
---

# Diátaxis documentation

Use this skill only for content in `packages/docs/` and `packages/web/public/onboarding.md`. For tasks spanning other paths, apply this guidance only to content in those locations.

Organize documentation around the reader's primary need. Use the framework to improve the requested content; a small correction does not require classification or a broader documentation audit.

| Need | Category | Outcome |
|---|---|---|
| Learn through guided practice | Tutorial | Build confidence by completing a concrete activity |
| Accomplish a real task | How-to guide | Reach a specific result with appropriate prerequisites |
| Look up precise technical facts | Reference | Find accurate details efficiently |
| Understand concepts and decisions | Explanation | Understand relationships, reasons, and tradeoffs |

## Scope and project conventions

Preserve the requested scope, technical facts, and existing documentation conventions. In Yello, documentation lives in `packages/docs/content/docs/` as MDX with `meta.json` navigation. Inspect nearby pages and navigation when creating or moving content. Do not introduce a `.docs/` tree or a new index-generation workflow.

Give a page a clear primary purpose. Brief context, examples, or troubleshooting can support that purpose. Split content when doing so materially improves its use, not merely because a paragraph resembles another category. A site need not contain all four categories unless its readers need them.

For reviews, report actionable findings and proposed changes rather than moving or deleting files. When restructuring is requested, preserve useful content, incoming links, navigation, and any needed redirects. Removing the original page is not an automatic final step.

## Choose the relevant reference

Templates are optional starting points, not required outlines. Keep existing frontmatter, MDX conventions, and useful page structure; omit sections that do not serve the reader.

- For a guided learning activity, use the [tutorial template](references/tutorial-template.md).
- For a task with known prerequisites, use the [how-to template](references/how-to-guide-template.md).
- For technical lookup material, use the [reference template](references/reference-template.md).
- For conceptual context and tradeoffs, use the [explanation template](references/explanation-template.md).
- For ambiguous classification or a structural audit, consult the relevant section of the [framework](references/framework.md).
- For an illustrative example when a template is insufficient, consult [examples](references/examples.md). Examples are not verified product facts or commands for the current project.
- Only for an explicitly requested standalone Markdown index, see the [index helper](references/standalone-index.md). It does not support Yello's MDX navigation.

## Completion

Deliver content that lets the intended reader learn, accomplish, look up, or understand the requested subject. Preserve technical meaning and distinguish verified behavior from unresolved factual questions. Check affected links and navigation when they change; use relevant documentation checks for the size and type of edit. Do not claim that instructions were executed unless they were.
