/**
 * On-device PII redaction for outbound chat messages (YELLO-56 follow-on).
 *
 * Runs @nationaldesignstudio/rampart (deterministic recognizers + a ~15 MB ONNX
 * classifier via transformers.js) in the browser so that redact-mode PII is
 * stripped *before* the message leaves the device. The server-side regex
 * sanitizer is unchanged and remains the enforcement backstop — this layer only
 * makes the redaction happen earlier, so raw values never reach the wire.
 *
 * Interaction with the YELLO-58 permission model, per category mode:
 * - `redact` — redacted here, on-device.
 * - `allow` / `ask` / `deny` — the raw value is sent through untouched: the
 *   server must see it to honor grants (`ask` hashes the value), pass allowed
 *   values verbatim, or block the send (`deny`). Redacting client-side would
 *   silently change those semantics.
 *
 * Rampart is used as a span *detector*, not a text rewriter: all spans are
 * collected against the original content and spliced exactly once through
 * `applyResolvedRedactionSpans`, whose keep-guard drops any span whose text
 * matches a non-redact-mode category. This is what keeps an `ask`-mode email
 * nested inside a redact-mode URL (`https://tony@example.com/`) on the wire
 * raw, so the server's grant/deny flow still sees it.
 */
import {
	createWorkerClassifier,
	detectHeuristics,
	mergeSpans,
	type NerDetector,
	type PiiLabel,
	premask,
	projectMaskedSpan,
	type Span,
} from "@nationaldesignstudio/rampart";
import {
	applyRegexRedactions,
	applyResolvedRedactionSpans,
	collectRegexRedactionSpans,
	type RedactionSpan,
} from "@yellobook/core/pii-redaction";
import type { PiiCategory, PiiMode } from "@/components/agents/types";

/**
 * Rampart labels owned by each Yello PII category. Some expanded backend
 * categories have no Rampart class and stay server/CLI-model-only.
 */
const CATEGORY_LABELS: Record<PiiCategory, readonly PiiLabel[]> = {
	email: ["EMAIL"],
	phone: ["PHONE"],
	ssn: ["SSN"],
	credit_card: ["CREDIT_CARD"],
	api_key: [],
	person: ["GIVEN_NAME", "SURNAME"],
	address: ["BUILDING_NUMBER", "STREET_NAME", "SECONDARY_ADDRESS", "CITY", "STATE", "ZIP_CODE"],
	date: [],
	url: ["URL"],
	account_number: ["BANK_ACCOUNT", "ROUTING_NUMBER"],
	secret: [],
};

const LABEL_CATEGORY: Partial<Record<PiiLabel, PiiCategory>> = Object.fromEntries(
	(Object.keys(CATEGORY_LABELS) as PiiCategory[]).flatMap((category) =>
		CATEGORY_LABELS[category].map((label) => [label, category]),
	),
);

export type PiiModes = Partial<Record<PiiCategory, PiiMode>>;

/** Labels the client must redact under `modes` — the `redact`-mode categories. */
export function clientRedactLabels(modes: PiiModes | undefined): PiiLabel[] {
	if (!modes) return [];
	const labels = new Set<PiiLabel>();
	for (const category of Object.keys(CATEGORY_LABELS) as PiiCategory[]) {
		if (modes[category] !== "redact") continue;
		for (const label of CATEGORY_LABELS[category]) labels.add(label);
	}
	return [...labels].sort();
}

/** Detects PII spans (all labels) against the original text. */
export type SpanDetector = (text: string) => Promise<readonly Span[]>;

export type DetectorLoader = () => Promise<SpanDetector>;

async function loadWorkerNer(): Promise<NerDetector | null> {
	try {
		// Dynamic so the worker asset URL is only resolved in the browser bundle.
		const { default: workerUrl } = await import("@/workers/pii-ner-worker?worker&url");
		const port = new Worker(workerUrl, { type: "module" }) as unknown as Parameters<typeof createWorkerClassifier>[0];
		const classifier = createWorkerClassifier(port, { device: "wasm" });
		await classifier.ready;
		return async (text) => (await classifier.detect(text)) as Span[];
	} catch {
		// Model or worker unavailable (offline, blocked CDN, unsupported browser):
		// rampart's synchronous recognizers still catch structured PII locally and
		// the server regex remains the backstop for the rest.
		return null;
	}
}

/** Rampart's guard pipeline (heuristics → premask → NER → merge), minus the
 * placeholder session table: we need raw-offset spans, not rewritten text. */
export function detectorFromNer(ner: NerDetector | null): SpanDetector {
	return async (text) => {
		const heuristic = detectHeuristics(text);
		if (!ner) return mergeSpans(heuristic);
		const map = premask(text, heuristic);
		const contextual: Span[] = [];
		for (const span of await ner(map.masked)) {
			const projected = projectMaskedSpan(span, text, map);
			if (projected !== null) contextual.push(projected);
		}
		return mergeSpans([...heuristic, ...contextual]);
	};
}

async function defaultLoader(): Promise<SpanDetector> {
	return detectorFromNer(await loadWorkerNer());
}

export type ProtectedMessage = {
	text: string;
	/** True when at least one value was replaced with a placeholder. */
	redacted: boolean;
};

/** Convert rampart spans for redact-mode categories into byte-offset splice spans. */
function toRedactionSpans(text: string, spans: readonly Span[], modes: PiiModes): RedactionSpan[] {
	const encoder = new TextEncoder();
	const byteOffset = (index: number) => encoder.encode(text.slice(0, index)).length;
	const out: RedactionSpan[] = [];
	for (const span of spans) {
		const category = LABEL_CATEGORY[span.label];
		if (!category || modes[category] !== "redact") continue;
		out.push({
			category,
			start: byteOffset(span.start),
			end: byteOffset(span.end),
			source: "model",
		});
	}
	return out;
}

/**
 * On-device guard. Loads the Rampart detector once (shared across chats) and
 * splices model + regex spans in a single pass so nested non-redact values are
 * preserved. Model errors fail open into the deterministic regex fallback; the
 * server sanitizer remains the enforcer.
 */
export class ChatPiiGuards {
	private detector: Promise<SpanDetector> | null = null;
	private readonly load: DetectorLoader;

	constructor(load: DetectorLoader = defaultLoader) {
		this.load = load;
	}

	/** Resolve (or start loading) the span detector when the chat's modes need
	 * Rampart. `null` means no Rampart labels are redact-mode; callers still run
	 * the deterministic regex fallback. */
	get(_chatId: string, modes: PiiModes | undefined): Promise<SpanDetector> | null {
		if (clientRedactLabels(modes).length === 0) return null;
		if (!this.detector) this.detector = this.load();
		return this.detector;
	}

	/** Redact `content` for sending. */
	async protect(chatId: string, modes: PiiModes | undefined, content: string): Promise<ProtectedMessage> {
		const detector = this.get(chatId, modes);
		if (!detector || !modes) return applyRegexRedactions(content, modes);
		try {
			const spans = toRedactionSpans(content, await (await detector)(content), modes);
			spans.push(...collectRegexRedactionSpans(content, modes));
			return applyResolvedRedactionSpans(content, spans, modes);
		} catch {
			this.detector = null;
			return applyRegexRedactions(content, modes);
		}
	}
}

export const chatPiiGuards = new ChatPiiGuards();
