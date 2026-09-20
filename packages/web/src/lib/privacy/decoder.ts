import type { PiiSpan } from "@yellobook/privacy";
import { MODEL_LABEL_CATEGORIES, MODEL_LABELS } from "@yellobook/privacy/model";

type Tag = "O" | "B" | "I" | "E" | "S";

type Label = { tag: Tag; category?: PiiSpan["category"]; predecessors: number[] };

function labelTable(names: readonly string[]): Label[] {
	const expected = new Set([
		"O",
		...MODEL_LABELS.flatMap((name) => ["B", "I", "E", "S"].map((tag) => `${tag}-${name}`)),
	]);

	if (
		names.length !== expected.size ||
		new Set(names).size !== expected.size ||
		names.some((name) => !expected.has(name))
	)
		throw new Error("Incompatible privacy model labels.");

	return names.map((name) => {
		if (name === "O") return { tag: "O", predecessors: [] };
		const modelLabel = MODEL_LABELS.find((label) => name.slice(2) === label);
		const tag = name[0];

		if (!modelLabel || (tag !== "B" && tag !== "I" && tag !== "E" && tag !== "S"))
			throw new Error("Incompatible privacy model label.");

		return {
			tag,
			category: MODEL_LABEL_CATEGORIES[modelLabel],
			predecessors: [names.indexOf(`B-${modelLabel}`), names.indexOf(`I-${modelLabel}`)],
		};
	});
}

function normalizeLogits(logits: Float32Array, count: number) {
	const probabilities = new Float32Array(logits.length);

	for (let row = 0; row < logits.length; row += count) {
		let max = -Infinity;

		for (let c = 0; c < count; c++) {
			if (!Number.isFinite(logits[row + c])) throw new Error("Invalid privacy model scores.");
			max = Math.max(max, logits[row + c]);
		}

		let sum = 0;

		for (let c = 0; c < count; c++) sum += Math.exp(logits[row + c] - max);
		const normalizer = max + Math.log(sum);

		for (let c = 0; c < count; c++) probabilities[row + c] = logits[row + c] - normalizer;
	}

	return probabilities;
}

function bestIndex(scores: Float64Array, candidates: readonly number[]) {
	let best = candidates[0];

	for (const candidate of candidates) if (scores[candidate] > scores[best]) best = candidate;

	return best;
}

function viterbiPath(logProbs: Float32Array, labels: readonly Label[]) {
	const count = labels.length;
	const closed = labels.flatMap((label, i) => (["O", "E", "S"].includes(label.tag) ? [i] : []));
	const fresh = labels.map((label) => ["O", "B", "S"].includes(label.tag));
	const previous = new Float64Array(count).fill(-Infinity);
	const next = new Float64Array(count);
	const back = new Int16Array(logProbs.length).fill(-1);

	for (let c = 0; c < count; c++) previous[c] = fresh[c] ? logProbs[c] : -Infinity;

	for (let row = count; row < logProbs.length; row += count) {
		const bestClosed = bestIndex(previous, closed);

		for (let c = 0; c < count; c++) {
			const best = fresh[c] ? bestClosed : bestIndex(previous, labels[c].predecessors);
			next[c] = previous[best] + logProbs[row + c];
			back[row + c] = best;
		}

		previous.set(next);
	}

	let best = bestIndex(previous, closed);

	if (!Number.isFinite(previous[best])) throw new Error("Privacy model could not decode this content.");
	const path = new Int16Array(logProbs.length / count);

	for (let t = path.length - 1; t >= 0; t--) {
		path[t] = best;
		best = back[t * count + best];
	}

	return path;
}

function trimmedSpan(
	category: PiiSpan["category"],
	start: number,
	end: number,
	bytes: Uint8Array,
): PiiSpan | undefined {
	// BPE can split a multibyte character. Match native token offsets by
	// widening selected pieces to whole UTF-8 characters before trimming.
	while (start > 0 && (bytes[start] & 0xc0) === 0x80) start--;

	while (end < bytes.length && (bytes[end] & 0xc0) === 0x80) end++;

	// The byte-level tokenizer includes leading whitespace in token pieces.
	while (start < end && bytes[start] <= 32) start++;

	while (end > start && bytes[end - 1] <= 32) end--;

	return start < end ? { start, end, category } : undefined;
}

function pathSpans(
	path: Int16Array,
	labels: readonly Label[],
	logProbs: Float32Array,
	offsets: readonly [number, number][],
	bytes: Uint8Array,
) {
	const spans: PiiSpan[] = [];
	let begin = 0;
	let score = 0;

	for (let t = 0; t < path.length; t++) {
		const label = labels[path[t]];

		if (label.tag === "B" || label.tag === "S") {
			begin = t;
			score = 0;
		}

		score += Math.exp(logProbs[t * labels.length + path[t]]);

		if (label.tag !== "E" && label.tag !== "S") continue;

		if (!label.category || score / (t - begin + 1) < 0.5) continue;
		const span = trimmedSpan(label.category, offsets[begin][0], offsets[t][1], bytes);

		if (span) spans.push(span);
	}

	return spans;
}

/** Constrained BIOES decoding, matching the native helper's uncalibrated 0.5 operating point. */
export function decodePiiLogits(
	logits: Float32Array,
	names: readonly string[],
	offsets: readonly [number, number][],
	bytes: Uint8Array,
): PiiSpan[] {
	const labels = labelTable(names);

	if (logits.length !== offsets.length * labels.length) throw new Error("Invalid privacy model output shape.");

	if (!offsets.length) return [];
	const logProbs = normalizeLogits(logits, labels.length);

	return pathSpans(viterbiPath(logProbs, labels), labels, logProbs, offsets, bytes);
}

/** Byte-level BPE pieces are invertible, including tokens that split a Unicode character. */
export function tokenByteOffsets(
	text: string,
	tokens: readonly string[],
	byteDecoder: Record<string, number>,
	specialTokens: readonly string[],
) {
	const bytes = new TextEncoder().encode(text);
	const offsets: [number, number][] = [];
	let cursor = 0;

	for (const token of tokens) {
		const piece = specialTokens.includes(token)
			? new TextEncoder().encode(token)
			: [...token].map((character) => Number(byteDecoder[character]));

		const start = cursor;

		for (const byte of piece) {
			if (!Number.isInteger(byte) || bytes[cursor] !== byte)
				throw new Error("Privacy token offsets do not match the content.");
			cursor++;
		}

		offsets.push([start, cursor]);
	}

	if (cursor !== bytes.length) throw new Error("Privacy tokenization did not cover all content.");

	return { bytes, offsets };
}
