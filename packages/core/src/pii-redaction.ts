import {
	CATEGORY_PATTERNS,
	DEFAULT_PII_MODES,
	globalPiiPattern,
	isLikelyCreditCard,
	type PiiCategory,
	type PiiMode,
	type PiiModes,
	REDACTION_LABELS,
} from "./pii-patterns";

export type GuardedText = {
	text: string;
	/** True when at least one span was replaced. */
	redacted: boolean;
};

export type RedactionSpan = {
	category: PiiCategory;
	/** UTF-8 byte offsets into the submitted text. */
	start: number;
	end: number;
	source?: "model" | "regex";
};

function redactModeCategories(modes: PiiModes | undefined): PiiCategory[] {
	if (!modes) return [];
	return (Object.keys(DEFAULT_PII_MODES) as PiiCategory[]).filter((category) => modes[category] === "redact");
}

/** The model fragments values into adjacent spans; merge same-category spans
 * split by a short gap that contains no whitespace (fragments of one value). */
const MERGE_GAP_MAX_BYTES = 16;

function mergeFragmentedSpans(
	bytes: Uint8Array,
	decoder: TextDecoder,
	spans: readonly RedactionSpan[],
): RedactionSpan[] {
	const merged: RedactionSpan[] = [];
	for (const span of spans) {
		const last = merged[merged.length - 1];
		if (last && last.category === span.category && last.source === span.source && span.start >= last.end) {
			const gap = decoder.decode(bytes.subarray(last.end, span.start));
			if (span.start - last.end <= MERGE_GAP_MAX_BYTES && !/\s/.test(gap)) {
				last.end = span.end;
				continue;
			}
		}
		merged.push({ ...span });
	}
	return merged;
}

function textMatchesCategoryPattern(category: PiiCategory, text: string): boolean {
	for (const match of text.matchAll(globalPiiPattern(category))) {
		if (category === "credit_card" && !isLikelyCreditCard(match[0])) continue;
		return true;
	}
	return false;
}

export function applyResolvedRedactionSpans(
	text: string,
	spans: readonly RedactionSpan[],
	modes?: PiiModes,
): GuardedText {
	const relevant = [...spans].sort((a, b) => a.start - b.start || b.end - a.end);
	if (relevant.length === 0) return { text, redacted: false };

	const bytes = new TextEncoder().encode(text);
	const decoder = new TextDecoder();
	const keepCategories = (Object.keys(CATEGORY_PATTERNS) as PiiCategory[]).filter((category) => {
		const mode: PiiMode | undefined = modes?.[category];
		return mode !== undefined && mode !== "redact";
	});

	const out: string[] = [];
	let cursor = 0;
	let redacted = false;

	for (const span of mergeFragmentedSpans(bytes, decoder, relevant)) {
		if (span.start < cursor || span.end <= span.start || span.end > bytes.length) continue;
		const spanText = decoder.decode(bytes.subarray(span.start, span.end));
		if (keepCategories.some((category) => textMatchesCategoryPattern(category, spanText))) continue;
		out.push(decoder.decode(bytes.subarray(cursor, span.start)));
		out.push(REDACTION_LABELS[span.category]);
		cursor = span.end;
		redacted = true;
	}

	out.push(decoder.decode(bytes.subarray(cursor)));
	return { text: out.join(""), redacted };
}

export function collectRegexRedactionSpans(text: string, modes: PiiModes | undefined): RedactionSpan[] {
	const encoder = new TextEncoder();
	const byteOffset = (index: number) => encoder.encode(text.slice(0, index)).length;
	const spans: RedactionSpan[] = [];
	for (const category of redactModeCategories(modes)) {
		for (const match of text.matchAll(globalPiiPattern(category))) {
			const value = match[0];
			if (category === "credit_card" && !isLikelyCreditCard(value)) continue;
			const startIndex = match.index ?? 0;
			spans.push({
				category,
				start: byteOffset(startIndex),
				end: byteOffset(startIndex + value.length),
				source: "regex",
			});
		}
	}
	return spans;
}

/**
 * Server-equivalent regex redaction for the requested redact-mode categories.
 * Dependency-free so browser clients can run the same deterministic fallback
 * without importing the daemon lifecycle code.
 */
export function applyRegexRedactions(text: string, modes: PiiModes | undefined): GuardedText {
	return applyResolvedRedactionSpans(text, collectRegexRedactionSpans(text, modes), modes);
}
