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

/** Yield JSX tag tokens from source text. */
function* scanTags(text: string): Generator<Tag> {
	const re = /<(\/?)([A-Za-z][A-Za-z0-9.]*)([^>]*?)(\/?)>/g;

	let m: RegExpExecArray | null;

	while ((m = re.exec(text))) {
		yield {
			closing: m[1] === "/",
			name: m[2],
			selfClosing: m[4] === "/" || /\/\s*$/.test(m[3]),
			index: m.index,
			raw: m[0],
		};
	}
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

type OverlayFrame = { kind: string; entry: number };

type OverlayHit = { kind: string; entry: number; index: number };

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

		const top = this.stack.at(-1);

		if (top && !owned) {
			top.buttonsOutside.push({
				index,
				inForm,
				inTableCell: ancestors.includes("TableCell"),
				iconOnly: /size="icon/.test(raw),
			});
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

class AlertTracker {
	private depth = 0;

	private pending: number[] = [];

	private hasAction = false;

	enter(name: string): void {
		if (name === "Alert") {
			this.depth++;
			this.pending.length = 0;
			this.hasAction = false;
		}

		if (name === "AlertAction") {
			this.hasAction = true;
		}
	}

	record(index: number, ancestors: string[]): void {
		if (this.depth > 0 && !ancestors.includes("AlertAction")) {
			this.pending.push(index);
		}
	}

	leave(name: string, text: string, file: string, warnings: Finding[]): void {
		if (name !== "Alert") {
			return;
		}

		this.depth = Math.max(0, this.depth - 1);

		if (!this.hasAction) {
			for (const index of this.pending) {
				warnings.push({
					rule: "R-ALERT-1",
					file,
					line: lineOf(text, index),
					detail: "<Button> inside <Alert> but outside <AlertAction>",
				});
			}
		}

		this.pending.length = 0;
	}
}

class OverlayTracker {
	private frames: OverlayFrame[] = [];

	private hits: OverlayHit[] = [];

	private footers = new Set<number>();

	enter(name: string, depth: number): void {
		if (overlayFooterFor(name)) {
			this.frames.push({ kind: name, entry: depth });
		}

		if (isFooterName(name)) {
			for (const frame of this.frames) {
				if (overlayFooterFor(frame.kind) === name) {
					this.footers.add(frame.entry);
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
			this.hits.push({ kind: frame.kind, entry: frame.entry, index });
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

		const rule = frame.kind.startsWith("AlertDialog")
			? "R-ADLG-1"
			: frame.kind.startsWith("Sheet")
				? "R-SHEET-1"
				: frame.kind.startsWith("Drawer")
					? "R-DRAW-1"
					: "R-DLG-1";

		for (const hit of this.hits) {
			if (hit.entry === frame.entry && !this.footers.has(frame.entry)) {
				warnings.push({
					rule,
					file,
					line: lineOf(text, hit.index),
					detail: `<Button> in <${frame.kind}> with no <${footer}>`,
				});
			}
		}

		this.hits = this.hits.filter((hit) => hit.entry !== frame.entry);
		this.footers.delete(frame.entry);
	}
}

function popTo(stack: string[], name: string): void {
	const index = stack.lastIndexOf(name);

	if (index >= 0) {
		stack.length = index;
	}
}

function checkRawElements(rel: string, text: string, warnings: Finding[]): void {
	if (rel.startsWith("src/components/ui/") || rel.includes(".test.")) {
		return;
	}

	for (const match of text.matchAll(/<(button|input)([\s>])/g)) {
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
			ancestors.push(tag.name);
			cards.enter(tag.name);
			alerts.enter(tag.name);
			overlays.enter(tag.name, ancestors.length);

			if (tag.name === "form") {
				formDepth++;
			}

			if (tag.name === "Button") {
				cards.record(tag.index, tag.raw, ancestors, formDepth > 0);
				alerts.record(tag.index, ancestors);
				overlays.record(tag.index, ancestors);
			}
		} else if (tag.closing) {
			popTo(ancestors, tag.name);
			cards.leave(tag.name, text, rel, errors);
			alerts.leave(tag.name, text, rel, warnings);
			overlays.leave(tag.name, text, rel, warnings);

			if (tag.name === "form") {
				formDepth = Math.max(0, formDepth - 1);
			}
		} else if (tag.name === "Button") {
			cards.record(tag.index, tag.raw, ancestors, formDepth > 0);
			alerts.record(tag.index, ancestors);
			overlays.record(tag.index, ancestors);
		}
	}

	checkRawElements(rel, text, warnings);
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
