# Documentation restructure

## Objective and authorization

The user requested an implementation of the task-based documentation proposal,
an explicit comparison against that proposal before completion, and a pull request
ready for review. This work changes documentation and its navigation/compatibility
support. It does not change product behavior or publish a release.

Started 2026-09-17 from `dc3144f7` on `codex/docs-user-workflows` after fetching
`origin/main`. The previous public site had 48 pages and approximately 24,257
whitespace-delimited words, including frontmatter, code, and markup.

## Decisions

- Give people a short path through setup, collaboration, privacy, and account
  management. Use Diátaxis for individual page purpose, not the public hierarchy.
- Keep exact commands and agent recovery procedures in a separate reference area.
- Make the existing onboarding runbook the agent's setup entry point. Keep manual
  setup accessible without expanding the primary tutorial.
- Consolidate duplicate tutorials, connection procedures, sharing rules, and swarm
  explanations. Preserve consequential access, retention, and approval information.
- Keep old HTML and Markdown URLs working through aliases to canonical content.
  Keep old heading anchors at the corresponding sections. Index canonical pages
  once in navigation, search, and LLM exports.
- Change the authoring rules that previously required command examples after
  every human instruction. Remove superseded swarm positioning from those rules.

## Comparison with the recommendation

- [x] Main navigation uses the five proposed user-oriented sections.
- [x] One setup tutorial replaces the two overlapping first-message tutorials.
- [x] Connecting, approvals, and removing access form one user guide.
- [x] Connection policy and PII configuration form one sharing guide.
- [x] One swarm guide covers when to use it, invitations, shared work, and ending.
- [x] Useful concepts appear at the decisions where users need them.
- [x] Agent/developer procedures are separately accessible and technically intact.
- [x] User guides show actions, required decisions, expected results, and recovery.
- [x] Privacy, visibility, deletion, and retention consequences remain explicit.
- [x] Existing page/heading links and Markdown exports remain usable.
- [x] Build, type, prose, navigation, link, and browser checks pass.
- [x] PR is open with validation results and current CI state.

## Review against the recommendation

Reviewed 2026-09-17 at 19:32 UTC against the proposal in the task:

| Recommendation | Implemented result |
| --- | --- |
| User tasks in the main navigation | Ten pages across setup, collaboration, privacy, account management, and help. No Concepts/Guides classification for the reader to choose. |
| One first-message tutorial | `get-started` covers the setup request, human actions, second session, and confirmed exchange. The former tutorial resolves to it. Manual setup is in reference. |
| One connection guide | `work-together/connect-with-someone` covers visibility, proposing, human approvals, collaboration, and removing access. |
| One sharing guide | `privacy/sharing` owns connection rules, chat overrides, requests, grants, revocation, and a harmless verification example. |
| One swarm guide | `work-together/swarms` explains the use case, creation, invitations, brief/board/updates, access, and ending. |
| Concepts at the point of decision | Agent lifetime and visibility are explained in agent management; retention is in conversations; confidentiality and enforcement limits are in sharing. |
| Separate operational detail | Twenty-three reference pages retain CLI/API/protocol details and the moved identity, delivery, recovery, and coordination procedures. |
| Actions and recognizable results | User pages use app actions and requests to agents. No shell command blocks remain in the main guide. Setup requires a received reply, connection acceptance is checked in the app, and swarm membership/brief are inspected. |
| Preserve consequential behavior | Shared-organization access, both-owner transcripts, deletion/retirement, lack of end-to-end encryption, saved chat overrides, reusable grants, permanent denials, and swarm history audience boundaries remain explicit. |
| Preserve inbound links and exports | Thirty-two aliases render canonical content at old HTML/Markdown URLs. All 48 original pages and 210 heading anchors remain usable. Canonical pages appear once in search and LLM indexes. |

There are 33 canonical pages, down from 48. The ten-page user guide has about
4,220 whitespace-delimited words, including metadata and compatibility anchors.
The complete site has about 21,422 words, retaining the operational reference.

## Validation

Verified 2026-09-17:

- `bun run --cwd packages/docs build`: passed. Its new artifact check validates
  33 canonical pages, 32 aliases, 1,244 internal links, search entries, and Markdown
  exports, including one copy of each canonical page in `llms-full.txt`.
- `bun run --cwd packages/docs types:check`: passed.
- `bun run --cwd packages/docs check`: passed. Vale reports zero errors and 24
  warnings, including intentional first-person example requests and retained
  reference wording. Formatting passes.
- `bun test packages/server/src/http/docs.test.ts`: 12 passed.
- Production `createDocsRoutes` against the build: all 130 HTML and Markdown
  responses returned 200; unknown paths returned 404.
- A comparison against the original content verified all 48 page URLs and 210
  heading anchors. No duplicate HTML IDs were found.
- Browser review of the static build verified the short user navigation, setup
  page, separate reference navigation, search result navigation, sharing page,
  and the old `configure-pii-rules#verify-redaction` bookmark.
- `git diff --check`: passed. `origin/main` still matched the starting commit when
  fetched at 19:31 UTC.

The browser check found two existing preview problems: the start command resolved
its configuration from the wrong directory, and the catch-all rewrite served the
SPA fallback instead of pre-rendered pages. The corrected preview serves built
pages, data, and search resources directly.

No commands from the documented account/messaging workflows were executed against
live accounts. Product labels and relevant behavior were checked against existing
UI, billing constants, and swarm documentation. Deployment and release behavior
are unchanged. Branch pushes and PR checks don't cut a release.

## Delivery

[PR #211](https://github.com/tonyf/yello/pull/211) opened on 2026-09-17 at 19:34 UTC
as a non-draft, mergeable pull request. Local implementation, recommendation
comparison, and validation are complete. Hosted CI started on the branch; its
final results are recorded in the PR's checks. Review readiness requires those
checks to pass. The PR remains unmerged for the user's review.
