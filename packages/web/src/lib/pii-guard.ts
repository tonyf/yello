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
 * Every other rampart label is kept: Yello only redacts what the chat policy
 * says to redact.
 */
import { type ChatGuard, createGuard, type PiiLabel } from "@nationaldesignstudio/rampart";
import { applyRegexRedactions } from "@yellobook/core/pii-redaction";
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

/** Exhaustive over rampart's label union — a compile error here means rampart
 * added a class and we must decide whether Yello keeps or redacts it. */
const ALL_LABELS = Object.keys({
	SSN: true,
	CREDIT_CARD: true,
	IP_ADDRESS: true,
	GIVEN_NAME: true,
	SURNAME: true,
	EMAIL: true,
	PHONE: true,
	URL: true,
	TAX_ID: true,
	BANK_ACCOUNT: true,
	ROUTING_NUMBER: true,
	GOVERNMENT_ID: true,
	PASSPORT: true,
	DRIVERS_LICENSE: true,
	BUILDING_NUMBER: true,
	STREET_NAME: true,
	SECONDARY_ADDRESS: true,
	CITY: true,
	STATE: true,
	ZIP_CODE: true,
} satisfies Record<PiiLabel, true>) as PiiLabel[];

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

function keepLabelsFor(redactLabels: readonly PiiLabel[]): PiiLabel[] {
	const drop = new Set(redactLabels);
	return ALL_LABELS.filter((label) => !drop.has(label));
}

export type GuardLoader = (keepLabels: readonly PiiLabel[]) => Promise<ChatGuard>;

async function defaultLoader(keepLabels: readonly PiiLabel[]): Promise<ChatGuard> {
	try {
		// Dynamic so the worker asset URL is only resolved in the browser bundle.
		const { default: workerUrl } = await import("@/workers/pii-ner-worker?worker&url");
		return await createGuard({ keepLabels, worker: workerUrl, device: "wasm" });
	} catch {
		// Model or worker unavailable (offline, blocked CDN, unsupported browser):
		// rampart's synchronous recognizers still catch structured PII locally and
		// the server regex remains the backstop for the rest.
		return createGuard({ keepLabels, heuristicsOnly: true });
	}
}

export type ProtectedMessage = {
	text: string;
	/** True when at least one value was replaced with a placeholder. */
	redacted: boolean;
};

function withRegexFallback(text: string, modes: PiiModes | undefined, alreadyRedacted = false): ProtectedMessage {
	const regex = applyRegexRedactions(text, modes);
	return { text: regex.text, redacted: alreadyRedacted || regex.redacted };
}

/**
 * Per-chat guard cache. Each chat keeps one rampart session table so repeated
 * values map to stable placeholders; the guard is rebuilt when the chat's
 * redact set changes.
 */
export class ChatPiiGuards {
	private readonly entries = new Map<string, { key: string; guard: Promise<ChatGuard> }>();
	private readonly load: GuardLoader;

	constructor(load: GuardLoader = defaultLoader) {
		this.load = load;
	}

	/** Resolve (or start loading) the Rampart guard for a chat. `null` means no
	 * Rampart labels are needed; callers still run deterministic regex fallback. */
	get(chatId: string, modes: PiiModes | undefined): Promise<ChatGuard> | null {
		const redactLabels = clientRedactLabels(modes);
		if (redactLabels.length === 0) {
			this.entries.delete(chatId);
			return null;
		}
		const key = redactLabels.join(",");
		const existing = this.entries.get(chatId);
		if (existing?.key === key) return existing.guard;
		const guard = this.load(keepLabelsFor(redactLabels));
		this.entries.set(chatId, { key, guard });
		return guard;
	}

	/**
	 * Redact `content` for sending. Rampart/model errors fail open into the
	 * deterministic regex fallback; the server sanitizer remains the enforcer.
	 */
	async protect(chatId: string, modes: PiiModes | undefined, content: string): Promise<ProtectedMessage> {
		const guard = this.get(chatId, modes);
		if (!guard) return withRegexFallback(content, modes);
		try {
			const result = await (await guard).protect(content);
			return withRegexFallback(result.text, modes, result.placeholders.length > 0);
		} catch {
			this.entries.delete(chatId);
			return withRegexFallback(content, modes);
		}
	}
}

export const chatPiiGuards = new ChatPiiGuards();
