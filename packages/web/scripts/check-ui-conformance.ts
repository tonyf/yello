/**
 * Conformance gate for docs/ui-conformance.md.
 *
 * Flags *candidates* — a human confirms semantics (e.g. a submit button inside
 * a <form> in CardContent is canonical and must not "move to footer"; row
 * action buttons inside TableCell are canonical per R-TBL-1 and exempt).
 *
 * Enforced (non-zero exit): R-CARD-1.
 * Advisory (printed, exit 0): R-DLG-1 / R-ADLG-1 / R-SHEET-1 / R-DRAW-1 /
 * R-ALERT-1 / G1.
 *
 * Heuristic limits (documented, not bugs to rediscover): the lexer is
 * quote/brace-aware but treats template literals as opaque strings, ignores
 * `<` in code text (e.g. `{a < b && ...}`), and only recognizes literal action
 * components (see isActionComponent) — custom submit/render-prop patterns are
 * out of scope. G1 may match inside comments or string literals.
 *
 * Usage: bun run scripts/check-ui-conformance.ts
 */

const ROOT = import.meta.dir + "/..";

type Finding = { file: string; line: number; rule: string; detail: string };

type Tag = { name: string; closing: boolean; selfClosing: boolean; index: number; raw: string };

type CardButton = { index: number; inForm: boolean; inTableCell: boolean; iconOnly: boolean };

const OVERLAY_FOOTER = {
	DialogContent: "DialogFooter",
	AlertDialogContent: "AlertDialogFooter",
	SheetContent: "SheetFooter",
	DrawerContent: "DrawerFooter",
} as const satisfies Record<string, string>;

/** Action components that must live in action slots (R-CARD-1/R-ALERT-1). */
function isActionComponent(name: string): boolean {
	const leaf = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : name;

	// Social provider groups are form-flow content: each button submits an auth
	// request and upstream Better Auth UI renders them inline in CardContent.
	if (leaf === "ProviderButtons") {
		return false;
	}

	return leaf === "Button" || leaf.endsWith("Button") || leaf.endsWith("Buttons");
}

/** Lowercase form elements own their submits, including dotted namespaces. */
function isFormElement(name: string): boolean {
	return name === "form" || name.startsWith("form.");
}

function lineOf(text: string, index: number): number {
	return text.slice(0, index).split("\n").length;
}

function overlayFooterFor(name: string): string | null {
	const entry = Object.entries(OVERLAY_FOOTER).find(([key]) => key === name);

	return entry ? entry[1] : null;
}

function isFooterName(name: string): boolean {
	return Object.values<string>(OVERLAY_FOOTER).includes(name);
}

type Cursor = { text: string; pos: number };

function skipQuoted(cursor: Cursor, quote: string): void {
	cursor.pos++;

	while (cursor.pos < cursor.text.length) {
		const ch = cursor.text[cursor.pos];

		if (ch === "\\") {
			cursor.pos += 2;

			continue;
		}

		cursor.pos++;

		if (ch === quote) {
			return;
		}
	}
}

function skipBalanced(cursor: Cursor): void {
	let depth = 0;

	while (cursor.pos < cursor.text.length) {
		const ch = cursor.text[cursor.pos];

		if (ch === "'" || ch === '"' || ch === "`") {
			skipQuoted(cursor, ch);

			continue;
		}

		if (ch === "{") {
			depth++;
		}

		if (ch === "}") {
			depth--;

			cursor.pos++;

			if (depth <= 0) {
				return;
			}

			continue;
		}

		cursor.pos++;
	}
}

function skipComment(cursor: Cursor): void {
	const end = cursor.text.indexOf("-->", cursor.pos + 4);

	cursor.pos = end === -1 ? cursor.text.length : end + 3;
}

function readTagName(cursor: Cursor): string {
	const rest = cursor.text.slice(cursor.pos);
	const match = /^[A-Za-z][A-Za-z0-9.]*/.exec(rest);

	if (!match) {
		return "";
	}

	cursor.pos += match[0].length;

	return match[0];
}

function readOneTag(cursor: Cursor, start: number): Tag | null {
	const { text } = cursor;

	const closing = text[cursor.pos + 1] === "/";

	cursor.pos += closing ? 2 : 1;

	const name = readTagName(cursor);

	if (!name) {
		return null;
	}

	while (cursor.pos < text.length) {
		const ch = text[cursor.pos];

		if (ch === "'" || ch === '"' || ch === "`") {
			skipQuoted(cursor, ch);

			continue;
		}

		if (ch === "{") {
			skipBalanced(cursor);

			continue;
		}

		if (ch === ">") {
			const raw = text.slice(start, cursor.pos + 1);
			const selfClosing = raw.endsWith("/>");

			cursor.pos++;

			return { name, closing, selfClosing, index: start, raw };
		}

		cursor.pos++;
	}

	return null;
}

/** Quote/brace-aware JSX tag scan — immune to `=>` and quoted `>` in props. */
function scanTags(text: string): Tag[] {
	const tags: Tag[] = [];
	const cursor: Cursor = { text, pos: 0 };

	while (cursor.pos < text.length) {
		const open = text.indexOf("<", cursor.pos);

		if (open === -1) {
			break;
		}

		cursor.pos = open;

		if (text.startsWith("<!--", open)) {
			skipComment(cursor);

			continue;
		}

		const next = text[open + 1] ?? "";

		if (!/[A-Za-z/]/.test(next)) {
			cursor.pos = open + 1;

			continue;
		}

		const tag = readOneTag(cursor, open);

		if (tag) {
			tags.push(tag);
		} else {
			cursor.pos = open + 1;
		}
	}

	return tags;
}

type OverlayFrame = { id: number; kind: string };

type OverlayHit = { id: number; kind: string; index: number };

/** Tracks one concern (cards, alerts, or overlays) during the tag walk. */
class CardTracker {
	private stack: Array<{ buttonsOutside: CardButton[] }> = [];

	enter(name: string): void {
		if (name === "Card") {
			this.stack.push({ buttonsOutside: [] });
		}
	}

	record(index: number, raw: string, ancestors: string[], inForm: boolean): void {
		const owned =
			ancestors.includes("CardAction") || ancestors.includes("CardFooter") || ancestors.includes("AlertAction");

		if (owned) {
			return;
		}

		const button: CardButton = {
			index,
			inForm,
			inTableCell: ancestors.includes("TableCell"),
			iconOnly: /\bsize="icon(?:"|\s|-)/.test(raw),
		};

		for (const frame of this.stack) {
			frame.buttonsOutside.push(button);
		}
	}

	leave(name: string, text: string, file: string, errors: Finding[]): void {
		if (name !== "Card") {
			return;
		}

		const done = this.stack.pop();

		if (!done) {
			return;
		}

		for (const button of done.buttonsOutside) {
			// Form submits stay with their form; table row actions are
			// canonical in-cell (R-TBL-1); icon-only buttons are inline
			// row/header affordances; AlertAction owns its buttons (R-ALERT-1).
			if (!button.inForm && !button.inTableCell && !button.iconOnly) {
				errors.push({
					rule: "R-CARD-1",
					file,
					line: lineOf(text, button.index),
					detail: "<Button> inside <Card> but outside <CardAction>/<CardFooter> and outside a <form>",
				});
			}
		}
	}
}

type AlertFrame = { pending: number[]; hasAction: boolean };

class AlertTracker {
	private stack: AlertFrame[] = [];

	enter(name: string): void {
		if (name === "Alert") {
			this.stack.push({ pending: [], hasAction: false });
		}

		if (name === "AlertAction") {
			const top = this.stack.at(-1);

			if (top) {
				top.hasAction = true;
			}
		}
	}

	record(index: number, ancestors: string[]): void {
		const top = this.stack.at(-1);

		if (top && !ancestors.includes("AlertAction")) {
			top.pending.push(index);
		}
	}

	leave(name: string, text: string, file: string, warnings: Finding[]): void {
		if (name !== "Alert") {
			return;
		}

		const done = this.stack.pop();

		if (!done || done.hasAction) {
			return;
		}

		for (const index of done.pending) {
			warnings.push({
				rule: "R-ALERT-1",
				file,
				line: lineOf(text, index),
				detail: "<Button> inside <Alert> but outside <AlertAction>",
			});
		}
	}
}

class OverlayTracker {
	private frames: OverlayFrame[] = [];

	private hits: OverlayHit[] = [];

	private footers = new Set<number>();

	private nextId = 1;

	enter(name: string): void {
		if (overlayFooterFor(name)) {
			this.frames.push({ id: this.nextId, kind: name });
			this.nextId++;
		}

		if (isFooterName(name)) {
			for (const frame of this.frames) {
				if (overlayFooterFor(frame.kind) === name) {
					this.footers.add(frame.id);
				}
			}
		}
	}

	record(index: number, ancestors: string[]): void {
		const frame = this.frames.at(-1);

		if (!frame) {
			return;
		}

		const inFooter =
			ancestors.includes("DialogFooter") ||
			ancestors.includes("AlertDialogFooter") ||
			ancestors.includes("SheetFooter") ||
			ancestors.includes("DrawerFooter");

		if (!inFooter) {
			this.hits.push({ id: frame.id, kind: frame.kind, index });
		}
	}

	leave(name: string, text: string, file: string, warnings: Finding[]): void {
		if (!overlayFooterFor(name)) {
			return;
		}

		const frame = this.frames.pop();

		if (!frame) {
			return;
		}

		const footer = overlayFooterFor(frame.kind) ?? "Footer";
		const rule = ruleForOverlay(frame.kind);

		for (const hit of this.hits) {
			if (hit.id === frame.id && !this.footers.has(frame.id)) {
				warnings.push({
					rule,
					file,
					line: lineOf(text, hit.index),
					detail: `<Button> in <${frame.kind}> with no <${footer}>`,
				});
			}
		}

		this.hits = this.hits.filter((hit) => hit.id !== frame.id);
		this.footers.delete(frame.id);
	}
}

function ruleForOverlay(kind: string): string {
	if (kind.startsWith("AlertDialog")) {
		return "R-ADLG-1";
	}

	if (kind.startsWith("Sheet")) {
		return "R-SHEET-1";
	}

	if (kind.startsWith("Drawer")) {
		return "R-DRAW-1";
	}

	return "R-DLG-1";
}

function popTo(stack: string[], name: string): void {
	const index = stack.lastIndexOf(name);

	if (index >= 0) {
		stack.length = index;
	}
}

function checkRawElements(rel: string, text: string, warnings: Finding[]): void {
	if (rel.startsWith("src/components/ui/") || rel.includes(".test.") || rel.includes(".stories.")) {
		return;
	}

	for (const match of text.matchAll(/<(button|input)([\s>/])/g)) {
		warnings.push({
			rule: "G1",
			file: rel,
			line: lineOf(text, match.index),
			detail: `raw <${match[1]}> — use the registry component`,
		});
	}
}

function checkFile(rel: string, text: string, errors: Finding[], warnings: Finding[]): void {
	const ancestors: string[] = [];
	const cards = new CardTracker();
	const alerts = new AlertTracker();
	const overlays = new OverlayTracker();

	let formDepth = 0;

	for (const tag of scanTags(text)) {
		if (!tag.closing && !tag.selfClosing) {
			openTag(tag, ancestors, cards, alerts, overlays);

			if (isFormElement(tag.name)) {
				formDepth++;
			}

			if (isActionComponent(tag.name)) {
				recordAction(tag, ancestors, cards, alerts, overlays, formDepth);
			}
		} else if (tag.closing) {
			popTo(ancestors, tag.name);
			cards.leave(tag.name, text, rel, errors);
			alerts.leave(tag.name, text, rel, warnings);
			overlays.leave(tag.name, text, rel, warnings);

			if (isFormElement(tag.name)) {
				formDepth = Math.max(0, formDepth - 1);
			}
		} else if (isActionComponent(tag.name)) {
			recordAction(tag, ancestors, cards, alerts, overlays, formDepth);
		}
	}

	checkRawElements(rel, text, warnings);
}

function openTag(
	tag: Tag,
	ancestors: string[],
	cards: CardTracker,
	alerts: AlertTracker,
	overlays: OverlayTracker,
): void {
	ancestors.push(tag.name);
	cards.enter(tag.name);
	alerts.enter(tag.name);
	overlays.enter(tag.name);
}

function recordAction(
	tag: Tag,
	ancestors: string[],
	cards: CardTracker,
	alerts: AlertTracker,
	overlays: OverlayTracker,
	formDepth: number,
): void {
	cards.record(tag.index, tag.raw, ancestors, formDepth > 0);
	alerts.record(tag.index, ancestors);
	overlays.record(tag.index, ancestors);
}

function report(findings: Finding[], label: string): void {
	const sorted = findings.sort((a, b) => (a.file < b.file ? -1 : 1) || a.line - b.line);

	for (const finding of sorted) {
		console.log(`${label} ${finding.file}:${finding.line} [${finding.rule}] ${finding.detail}`);
	}
}

const errors: Finding[] = [];

const warnings: Finding[] = [];

const glob = new Bun.Glob("src/**/*.tsx");

for await (const absolute of glob.scan({ cwd: ROOT, absolute: true })) {
	const rel = absolute.slice(absolute.lastIndexOf("/src/") + 1);
	const text = await Bun.file(absolute).text();

	checkFile(rel, text, errors, warnings);
}

report(warnings, "warn");

if (errors.length === 0) {
	console.log(
		warnings.length === 0
			? "ui-conformance: clean."
			: `ui-conformance: ${warnings.length} advisory candidate(s), 0 errors.`,
	);
} else {
	report(errors, "error");
	console.log(`\nui-conformance: ${errors.length} error(s) — confirm semantics before "fixing".`);
	process.exit(1);
}
