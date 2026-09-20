/** Client-only deterministic detection supplements the local model's eight labels. */
import { createPiiRevealTokenPattern, DETERMINISTIC_PII_CATEGORIES } from "./policy";
import { contentDigest, PiiReport, readPiiReport, type PiiSpan } from "./protocol";

const CATEGORY_PATTERNS: Record<(typeof DETERMINISTIC_PII_CATEGORIES)[number], RegExp> = {
	email: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i,
	phone: /(?<!\w)(?:\+?1[-.\s]*)?(?:\(\d{3}\)|\d{3})[-.\s]*\d{3}[-.\s]*\d{4}(?!\w)/,
	ssn: /\b\d{3}-?\d{2}-?\d{4}\b/,
	credit_card: /(?<!\d)(?:\d[ -]*?){13,19}(?!\d)/,
	api_key: /\b(?:sk-[A-Za-z0-9_-]{16,}|yl_[A-Za-z0-9_-]{16,}|yle_[A-Za-z0-9_-]{16,})\b/,
	url: /\bhttps?:\/\/[^\s<>"']+/i,
	account_number: /\b(?:account|acct|routing)\s*(?:number|no\.?|#)?\s*[:#=]?\s*\d[ \d-]{5,24}\d\b/i,
	secret:
		/\b(?:password|passwd|pwd|secret|token|access[_ -]?token|refresh[_ -]?token|api[_ -]?secret)\s*[:=]\s*['"]?[A-Za-z0-9_/+=:-]{8,}['"]?/i,
};

function globalPiiPattern(category: (typeof DETERMINISTIC_PII_CATEGORIES)[number]): RegExp {
	const pattern = CATEGORY_PATTERNS[category];

	return new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
}

function isLikelyCreditCard(candidate: string): boolean {
	const digits = candidate.replace(/\D/g, "");

	if (digits.length < 13 || digits.length > 19) return false;

	let sum = 0;
	let shouldDouble = false;

	for (let index = digits.length - 1; index >= 0; index -= 1) {
		const digit = Number.parseInt(digits[index] ?? "", 10);

		if (!Number.isInteger(digit)) return false;
		let next = digit;

		if (shouldDouble) {
			next *= 2;

			if (next > 9) next -= 9;
		}

		sum += next;
		shouldDouble = !shouldDouble;
	}

	return sum % 10 === 0;
}

function byteOffsets(content: string) {
	const offsets = new Uint32Array(content.length + 1);
	let index = 0;
	let byte = 0;

	for (const character of content) {
		offsets[index] = byte;
		index += character.length;
		byte += new TextEncoder().encode(character).length;
	}

	offsets[content.length] = byte;

	return offsets;
}

function deterministicSpans(content: string, offsets: Uint32Array): PiiSpan[] {
	const spans: PiiSpan[] = [];

	for (const category of DETERMINISTIC_PII_CATEGORIES) {
		for (const match of content.matchAll(globalPiiPattern(category))) {
			if (category === "credit_card" && !isLikelyCreditCard(match[0])) continue;
			const start = offsets[match.index];
			const end = offsets[match.index + match[0].length];

			if (start === undefined || end === undefined) throw new Error("Invalid deterministic PII offsets.");
			spans.push({ category, start, end });
		}
	}

	return spans;
}

/** Reveal tokens are protocol syntax. Their grants are enforced separately by the server. */
function outsideRevealTokens(content: string, spans: readonly PiiSpan[], offsets: Uint32Array): PiiSpan[] {
	const tokens = [...content.matchAll(createPiiRevealTokenPattern())].map((match) => {
		const start = offsets[match.index];
		const end = offsets[match.index + match[0].length];

		if (start === undefined || end === undefined) throw new Error("Invalid reveal token offsets.");

		return { start, end };
	});

	const result: PiiSpan[] = [];
	let firstToken = 0;

	for (const span of [...spans].sort((a, b) => a.start - b.start)) {
		while ((tokens[firstToken]?.end ?? Infinity) <= span.start) firstToken++;
		result.push(...splitAroundTokens(span, tokens, firstToken));
	}

	return result;
}

function splitAroundTokens(span: PiiSpan, tokens: readonly { start: number; end: number }[], first: number): PiiSpan[] {
	const result: PiiSpan[] = [];
	let start = span.start;

	for (let i = first; i < tokens.length; i++) {
		const token = tokens[i];

		if (!token || token.start >= span.end) break;

		if (start < token.start) result.push({ ...span, start, end: token.start });
		start = Math.max(start, token.end);
	}

	if (start < span.end) result.push({ ...span, start });

	return result;
}

function canonicalSpans(spans: readonly PiiSpan[]) {
	const unique = new Map(spans.map((span) => [`${span.start}:${span.end}:${span.category}`, span]));

	return [...unique.values()].sort(
		(a, b) => a.start - b.start || b.end - a.end || a.category.localeCompare(b.category),
	);
}

/** The caller must complete model inference successfully before building a report. */
export async function createPiiReport(content: string, modelSpans: readonly PiiSpan[]): Promise<PiiReport> {
	const offsets = byteOffsets(content);
	const spans = [...modelSpans, ...deterministicSpans(content, offsets)];

	const report = PiiReport.parse({
		v: 1,
		sha256: await contentDigest(content),
		spans: canonicalSpans(spans),
	});

	await readPiiReport(content, report);

	return PiiReport.parse({ ...report, spans: canonicalSpans(outsideRevealTokens(content, report.spans, offsets)) });
}
