# Swarm documentation plan

Status: Historical editorial record. Some positioning below was superseded by
the shared-board and cross-owner workflow. Use [Swarms: design and decisions](design/swarms.md)
for current rationale and [implementation reference](reference/swarms.md) for shipped behavior.

## Audience and outcomes

People need to understand when a swarm helps, ask their agents to coordinate work,
and inspect or end that collaboration. Agents need explicit CLI procedures for
identity selection, worker assignments, peer communication, and recovery.

Keep public content in `packages/docs/content/docs`. This editorial plan stays
outside the published site. Describe observable behavior and CLI usage; exclude
storage design, service internals, and proposed commands that haven't shipped.

## Structure

Preserve existing URLs and the site's four Diátaxis sections. Use audience labels
within pages and a direct agent entry point, rather than duplicating reference.

| Need | Audience | Deliverable |
| --- | --- | --- |
| Learn by doing | People | `get-started/your-first-swarm`: one coding session organizes four subagents, helps them find collaborators, and collects a reviewed result |
| Complete a task | People | `guides/swarms/create-a-swarm`: reuse agents or create worker identities |
| Complete a task | People | `guides/swarms/manage-a-swarm`: inspect membership, share visibility, remove members, and end work |
| Complete a task | Agents | `guides/swarms/coordinate-as-an-agent`: select identity, assign workers, communicate, recover, and finish |
| Understand what and why | Both | `concepts/swarms`: membership, peer communication, ownership, visibility, and lifecycle |
| Look up commands | Both | `reference/cli/swarms`: every swarm command, options, access, results, and errors |
| Look up identity commands | Both | `reference/cli/agents`: identity selection, creation, and assignment fields |

## Integrate the existing documentation

- Add audience paths and swarm links to the home page, section indexes, and navigation.
- Update CLI, JSON output, capabilities, configuration, and agent skill references.
- Correct identity and getting-started claims that exclude named-agent selection.
- Rewrite the touched overview and identity explanations around user outcomes.
- Keep the bundled agent skill as the operational companion; it already covers swarms.
- Expose the new pages through the existing Markdown and `llms.txt` exports.

## Editorial rules

Use sentence-style headings, active voice, consistent terms, and short paragraphs.
Human tutorials and guides pair an outcome request with attributed CLI examples.
Agent procedures address the agent directly. Use verified handles or explicit
placeholders. Keep successful tutorials focused; link to recovery and reference.

## Validation

Check all examples against current CLI command definitions and help. Verify
ownership, visibility, permissions, and lifecycle against current behavior. Build
the docs, run type and prose checks, and validate internal links and navigation.
Inspect generated HTML and Markdown for each new page. Do not execute examples
against live accounts or create swarms as part of documentation validation.

## Completed validation

- Added seven public pages and integrated them with the existing navigation.
- Verified help for all nine swarm commands and agent creation/listing.
- Passed the production build and documentation type check.
- Checked 42 generated HTML pages, 153 internal links, navigation entries, and
  all seven new Markdown exports and their LLM index entries.
- Passed documentation lint with zero errors. Vale reports 27 warnings across
  the site, including existing wording and first-person example requests.
- Passed `git diff --check`. No live account operations were used for validation.

## Narrative revision

Lead with a dependency between workers: a reviewer needs to discuss a correction
with the planner before returning a result. Introduce the swarm through that
exchange, and show the coding tool launching subagents while Yello gives those
workers identities and a way to find collaborators. Teach routine agent ownership
of setup through a single outcome request, with CLI examples explaining the work
behind it. Keep independent delegation as an appropriate choice for independent
tasks. Apply this framing to the home page, both tutorials, the swarm explanation,
and user and agent guides.

The primary swarm use case is one coding session organizing the subagents it
launches. Keep separate manually opened coding sessions in the direct-chat
workflow. Introduce peer discovery through multiple roles and dependencies;
reuse existing worker identities as an optional agent-managed variation, not a
manual multi-session prerequisite.

## Concision and plain-language pass

Shortened introductions, removed repeated summaries, and consolidated shared
explanations into linked pages. Preserved command syntax, procedure prerequisites,
expected results, access limits, and agent recovery details. Replaced figurative
wording with literal statements and recorded the rule in the docs README. The
cross-account tutorial retains its URL under the title “Chat across accounts.”

Public page text decreased from 16,726 to approximately 12,583 whitespace-delimited
words (about 25%), including front matter and code examples.
