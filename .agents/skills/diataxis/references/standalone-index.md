# Standalone Markdown index helper

Use only when the user requests an index for a standalone Markdown tree with `tutorials/`, `how-to/`, `reference/`, and `explanation/` folders. This legacy helper does not process MDX, frontmatter titles, or `meta.json` navigation and must not be used for Yello's documentation site.

From the repository root:

```bash
python3 .agents/skills/diataxis/scripts/generate_index.py /path/to/standalone-docs
```

The destination directory must exist. The helper overwrites its `index.md`; inspect an existing index before replacing authored content. It reads titles only from a first-line Markdown heading and emits a legacy “Copilot Workspace Documentation Index” title. Review the generated title and links before delivery. Omit this helper when those limitations do not fit the requested output.
