---
name: microsoft-style
description: Write and edit documentation, UI text, and technical content following the Microsoft Writing Style Guide. Use when writing or reviewing docs, product copy, error messages, procedures, API references, or release notes; when the user asks for "Microsoft style", a style pass, or a tone/voice/consistency review; or when questions arise about capitalization, punctuation, word choice, terminology, bias-free language, or accessibility in writing.
---

# Microsoft Writing Style Guide

Distilled from the Microsoft Writing Style Guide (learn.microsoft.com/style-guide). Apply it to any technical or product writing: docs, UI text, error messages, marketing copy, API references.

## Voice: warm and relaxed, crisp and clear, ready to lend a hand

- **Warm and relaxed** — Natural, like talking to a person. Use contractions (*it's*, *you're*, *we're*, *let's*). Short everyday words. It's OK to start sentences with *And*, *But*, or *So*, and to end them with prepositions.
- **Crisp and clear** — Write for scanning first, reading second. Get to the point fast: lead with what matters, prune every excess word. Bigger ideas, fewer words.
- **Ready to lend a hand** — Show customers you're on their side. Anticipate their next question. Focus on what they can do, not on the system or on what they can't.

## Golden rules (apply always)

1. **Write to *you*, in second person.** Talk directly to the reader. Avoid *the user*; reserve *we* for Microsoft-as-author sparingly.
2. **Active voice, present tense, indicative mood.** Imperative mood for instructions ("Select **Save**"), never for suggestions.
3. **Start statements and steps with verbs.** Cut *you can* / *there is* / *in order to* openers when the verb can lead.
4. **Sentence-style capitalization everywhere** — headings, titles, list items, UI labels. Capitalize only the first word and proper nouns. Never use all caps for emphasis.
5. **Short sentences, short paragraphs, scannable structure.** Aim for ≤25-word sentences. Use headings, lists, and tables to break up prose. Whittle a paragraph to a sentence, a sentence to a phrase, if you can.
6. **One term per concept, the simplest term that works.** Don't alternate synonyms for variety. No jargon, no invented words, no Latin (*e.g.* → *for example*; *i.e.* → *that is*; *etc.* → *and more*, or end the list with *and X*).
7. **Oxford comma; one space after periods; no end punctuation on headings or list fragments.** Skip end periods on list items of three or fewer words; keep them on complete sentences.
8. **No *please*, no *simply*, no *easy*, no exclamation points** (at most one for truly exceptional moments). Don't blame the user; don't over-apologize.
9. **Bias-free and people-first.** Gender-neutral language (singular *they*, never *he/she*). Diverse, respectful examples. *Person with a disability*, not *disabled person*. *Allow list/block list*, not *whitelist/blacklist*. *Master/subordinate*, not *master/slave*. Avoid violent or militaristic terms (*kill*, *hit*, *abort*).
10. **Spell out an acronym at first use only if it's not more familiar than its expansion** — *application programming interface (API)* is unnecessary; *personally identifiable information (PII)* is not. Don't create acronyms for convenience.

## Workflow

1. **Before writing**, know the audience, their goal, and the one thing the content must accomplish (see `references/content-structure.md`).
2. **While writing**, load the reference file for what you're producing (routing table below). For any specific term, check `references/a-z-word-list.md` first.
3. **Before finishing**, do a style pass against the golden rules above, then verify: every heading sentence-cased, every step starts with a verb or the *where* ("On the **Settings** tab, select…"), every term used consistently, no bias or ableist framing.

## Reference routing

Load the file(s) matching the task; each is a self-contained distillation.

| Task | Read |
|---|---|
| Any prose — tone, phrasing, vocabulary | `references/voice-and-word-choice.md` |
| Checking a specific word or term | `references/a-z-word-list.md` |
| Sentence construction, pronouns, tense, modifiers | `references/grammar.md` |
| Commas, hyphens, dashes, quotes, colons… | `references/punctuation.md` |
| Capitalization, numbers, dates/times, units, acronyms, bold/italic/code, titles, URLs | `references/capitalization-and-mechanics.md` |
| Step-by-step instructions, describing UI, keys/mouse/touch verbs | `references/procedures-and-ui.md` |
| Page/document structure: headings, lists, tables, planning, SEO | `references/content-structure.md` |
| Inclusive language, accessibility, alt text | `references/accessibility-and-bias-free.md` |
| API/SDK reference docs, code examples, developer formatting | `references/developer-content.md` |
| Content for translation or worldwide audiences | `references/global-communications.md` |

## Quick self-check before delivering

- Would you say this sentence out loud to a colleague? If not, rewrite it.
- Can any sentence lose words without losing meaning? Cut them.
- Does every instruction tell the reader where to act and what to do, in that order?
- Is anything capitalized that isn't a proper noun or product name?
- Could a reader outside the US, or using a screen reader, misread anything?
