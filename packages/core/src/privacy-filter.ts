/**
 * On-device PII redaction for CLI/TUI outbound chat messages (YELLO-56).
 *
 * Talks to the `privacy-filter-serve` daemon (github.com/tonyf/privacy-filter),
 * an ML NER model served as HTTP over a Unix domain socket. Mirrors the web
 * app's rampart guard (packages/web/src/lib/pii-guard.ts): only `redact`-mode
 * categories are redacted on-device — `allow`/`ask`/`deny` values must reach
 * the server raw or the YELLO-58 grant flow (value hashes) breaks. Local
 * redaction runs in two stages: model spans first, then deterministic regexes
 * that mirror the server sanitizer. The server regex sanitizer stays the
 * enforcement backstop.
 *
 * Lifetime model: the daemon is a per-user singleton, started explicitly
 * (`yello privacy-filter start` or the TUI command palette) and detached from
 * the client that started it. Send paths never auto-spawn it; they probe the
 * socket with a short timeout and skip only the model stage when it is down.
 * State (pidfile) and logs live under `<config>/privacy-filter/`.
 */

import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

export type PiiCategory =
	| "email"
	| "phone"
	| "ssn"
	| "credit_card"
	| "api_key"
	| "person"
	| "address"
	| "date"
	| "url"
	| "account_number"
	| "secret";
export type PiiMode = "allow" | "ask" | "deny" | "redact";
export type PiiModes = Partial<Record<PiiCategory, PiiMode>>;

/**
 * Model NER categories owned by each Yello PII category. Includes the legacy
 * Rampart-style labels used by earlier local guards and the OpenAI Privacy
 * Filter taxonomy (`private_email`, `account_number`, `secret`, ...).
 */
const CATEGORY_MODEL_LABELS: Record<PiiCategory, readonly string[]> = {
	email: ["EMAIL", "private_email"],
	phone: ["PHONE", "private_phone"],
	ssn: ["TAX_ID", "GOVERNMENT_ID"],
	credit_card: ["CREDIT_CARD"],
	api_key: [],
	person: ["GIVEN_NAME", "SURNAME", "private_person"],
	address: ["BUILDING_NUMBER", "STREET_NAME", "SECONDARY_ADDRESS", "CITY", "STATE", "ZIP_CODE", "private_address"],
	date: ["private_date"],
	url: ["URL", "private_url"],
	account_number: ["BANK_ACCOUNT", "ROUTING_NUMBER", "account_number"],
	secret: ["secret"],
};

const PII_CATEGORIES: readonly PiiCategory[] = [
	"email",
	"phone",
	"ssn",
	"credit_card",
	"api_key",
	"person",
	"address",
	"date",
	"url",
	"account_number",
	"secret",
];

/** Same placeholders the server sanitizer writes, so recipients see one format. */
export const LOCAL_REDACTION_LABELS: Record<PiiCategory, string> = {
	email: "[redacted email]",
	phone: "[redacted phone]",
	ssn: "[redacted ssn]",
	credit_card: "[redacted card]",
	api_key: "[redacted api key]",
	person: "[redacted person]",
	address: "[redacted address]",
	date: "[redacted date]",
	url: "[redacted url]",
	account_number: "[redacted account number]",
	secret: "[redacted secret]",
};

/**
 * The server sanitizer's deterministic patterns (chat-sanitization.ts). Used
 * here only as a keep-guard: the model sometimes classifies a value across
 * category lines (an SSN as PHONE, say), and locally redacting a value whose
 * true category is in ask/allow/deny mode would destroy the raw value the
 * server needs for the YELLO-58 grant/deny flow. A span whose text matches a
 * non-redact-mode category's pattern is therefore left for the server.
 */
const SERVER_CATEGORY_PATTERNS: Partial<Record<PiiCategory, RegExp>> = {
	email: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i,
	phone: /(?<!\w)(?:\+?1[-.\s]*)?(?:\(\d{3}\)|\d{3})[-.\s]*\d{3}[-.\s]*\d{4}(?!\w)/,
	ssn: /\b\d{3}-?\d{2}-?\d{4}\b/,
	credit_card: /(?<!\d)(?:\d[ -]*?){13,19}(?!\d)/,
	api_key: /\b(?:sk-[A-Za-z0-9_-]{16,}|yl_[A-Za-z0-9_-]{16,}|yle_[A-Za-z0-9_-]{16,})\b/,
	url: /\bhttps?:\/\/[^\s<>"']+/i,
};

/** The model rejects inputs over 512 tokens; chunk well under that. */
const MAX_DETECT_BYTES = 1200;

function yelloConfigDir() {
	return process.env.YELLO_CONFIG_DIR ?? join(homedir(), ".config", "yello");
}

export function privacyFilterDir() {
	return join(yelloConfigDir(), "privacy-filter");
}

/** Keep this short: macOS caps Unix socket paths at 104 bytes. */
export function privacyFilterSocketPath() {
	return process.env.YELLO_PRIVACY_FILTER_SOCKET ?? join(privacyFilterDir(), "daemon.sock");
}

function daemonStateFile() {
	return join(privacyFilterDir(), "daemon.json");
}

export function privacyFilterLogFile() {
	return join(privacyFilterDir(), "daemon.log");
}

/** Where `privacy-filter-serve` looks for model assets by default. */
export function privacyFilterModelCacheDir() {
	return join(homedir(), ".cache", "privacy-filter");
}

export const PRIVACY_FILTER_MODEL_FILE = "model_q4.onnx";
export const PRIVACY_FILTER_TOKENIZER_FILE = "tokenizer.json";
export const PRIVACY_FILTER_BIN_ENV = "YELLO_PRIVACY_FILTER_BIN";
export const PRIVACY_FILTER_REPO_ENV = "YELLO_PRIVACY_FILTER_REPO";

export type PrivacyFilterSpan = {
	category: string;
	/** UTF-8 byte offsets into the submitted text. */
	start: number;
	end: number;
	start_token: number;
	end_token: number;
	score: number;
};

type RawPrivacyFilterSpan = Partial<PrivacyFilterSpan> & {
	label?: unknown;
	entity_group?: unknown;
};

function normalizePrivacyFilterSpan(value: RawPrivacyFilterSpan): PrivacyFilterSpan | null {
	const category = value.category ?? value.label ?? value.entity_group;
	if (typeof category !== "string") return null;
	if (typeof value.start !== "number" || typeof value.end !== "number") return null;
	return {
		category,
		start: value.start,
		end: value.end,
		start_token: typeof value.start_token === "number" ? value.start_token : 0,
		end_token: typeof value.end_token === "number" ? value.end_token : 0,
		score: typeof value.score === "number" ? value.score : 1,
	};
}

/**
 * HTTP-over-UDS client for privacy-filter-serve. The URL host is a
 * placeholder; Bun routes the request through the `unix` socket option.
 */
export class PrivacyFilterClient {
	readonly socketPath: string;

	constructor(socketPath = privacyFilterSocketPath()) {
		this.socketPath = socketPath;
	}

	private async request(path: string, init: RequestInit, timeoutMs: number): Promise<Response> {
		const options: RequestInit & { unix: string } = {
			...init,
			unix: this.socketPath,
			signal: AbortSignal.timeout(timeoutMs),
		};
		return fetch(`http://privacy-filter${path}`, options);
	}

	async health(timeoutMs = 500): Promise<boolean> {
		if (!existsSync(this.socketPath)) return false;
		try {
			const res = await this.request("/health", { method: "GET" }, timeoutMs);
			return res.ok;
		} catch {
			return false;
		}
	}

	async detect(text: string, timeoutMs = 10_000): Promise<PrivacyFilterSpan[]> {
		const res = await this.request(
			"/detect",
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ text }),
			},
			timeoutMs,
		);
		if (!res.ok) throw new Error(`privacy-filter /detect failed: HTTP ${res.status}`);
		const body = (await res.json()) as { spans?: RawPrivacyFilterSpan[]; detected_spans?: RawPrivacyFilterSpan[] };
		return (body.spans ?? body.detected_spans ?? []).flatMap((span) => {
			const normalized = normalizePrivacyFilterSpan(span);
			return normalized ? [normalized] : [];
		});
	}

	async redact(text: string, timeoutMs = 10_000): Promise<{ redacted: string; spans: PrivacyFilterSpan[] }> {
		const res = await this.request(
			"/redact",
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ text }),
			},
			timeoutMs,
		);
		if (!res.ok) throw new Error(`privacy-filter /redact failed: HTTP ${res.status}`);
		return (await res.json()) as { redacted: string; spans: PrivacyFilterSpan[] };
	}
}

/** Model label → Yello category, for the categories `modes` puts in redact mode. */
export function redactModeModelLabels(modes: PiiModes | undefined): Map<string, PiiCategory> {
	const labels = new Map<string, PiiCategory>();
	if (!modes) return labels;
	for (const category of Object.keys(CATEGORY_MODEL_LABELS) as PiiCategory[]) {
		if (modes[category] !== "redact") continue;
		for (const label of CATEGORY_MODEL_LABELS[category]) labels.set(label, category);
	}
	return labels;
}

function normalizeModelLabel(label: string): string {
	return label.replace(/^[BIES]-/, "");
}

export type GuardedText = {
	text: string;
	/** True when at least one span was replaced. */
	redacted: boolean;
};

function redactModeCategories(modes: PiiModes | undefined): PiiCategory[] {
	if (!modes) return [];
	return PII_CATEGORIES.filter((category) => modes[category] === "redact");
}

/** The model fragments values into adjacent spans; merge same-category spans
 * split by a short gap that contains no whitespace (fragments of one value). */
const MERGE_GAP_MAX_BYTES = 16;

type ResolvedSpan = { category: PiiCategory; start: number; end: number; source?: "model" | "regex" };

function mergeFragmentedSpans(bytes: Uint8Array, decoder: TextDecoder, spans: readonly ResolvedSpan[]): ResolvedSpan[] {
	const merged: ResolvedSpan[] = [];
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

function applyResolvedSpans(text: string, spans: readonly ResolvedSpan[], modes?: PiiModes): GuardedText {
	const relevant = [...spans].sort((a, b) => a.start - b.start || b.end - a.end);
	if (relevant.length === 0) return { text, redacted: false };

	const bytes = new TextEncoder().encode(text);
	const decoder = new TextDecoder();
	const keepPatterns = Object.entries(SERVER_CATEGORY_PATTERNS)
		.filter(([category]) => {
			const mode = modes?.[category as PiiCategory];
			return mode !== undefined && mode !== "redact";
		})
		.map(([, pattern]) => pattern);

	const out: string[] = [];
	let cursor = 0;
	let redacted = false;

	for (const span of mergeFragmentedSpans(bytes, decoder, relevant)) {
		if (span.start < cursor || span.end <= span.start || span.end > bytes.length) continue;
		const spanText = decoder.decode(bytes.subarray(span.start, span.end));
		if (span.source !== "regex" && keepPatterns.some((pattern) => pattern.test(spanText))) continue;
		out.push(decoder.decode(bytes.subarray(cursor, span.start)));
		out.push(LOCAL_REDACTION_LABELS[span.category]);
		cursor = span.end;
		redacted = true;
	}

	out.push(decoder.decode(bytes.subarray(cursor)));
	return { text: out.join(""), redacted };
}

/**
 * Replace matching-category spans with placeholders. Span offsets are UTF-8
 * byte offsets (the daemon's contract), so splicing happens on bytes. Spans
 * whose text a non-redact-mode category's server pattern claims are kept raw
 * (see SERVER_CATEGORY_PATTERNS).
 */
export function applyRedactionSpans(
	text: string,
	spans: readonly PrivacyFilterSpan[],
	labelToCategory: ReadonlyMap<string, PiiCategory>,
	modes?: PiiModes,
): GuardedText {
	const relevant = spans.flatMap((span) => {
		const category = labelToCategory.get(normalizeModelLabel(span.category));
		return category ? [{ category, start: span.start, end: span.end, source: "model" as const }] : [];
	});
	return applyResolvedSpans(text, relevant, modes);
}

function globalPattern(pattern: RegExp): RegExp {
	const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
	return new RegExp(pattern.source, flags);
}

function isLikelyCreditCard(candidate: string) {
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

/**
 * Server-equivalent regex redaction for the requested redact-mode categories.
 * Runs after the model stage to catch structured values the model misses
 * (notably API keys, which have no model label).
 */
export function applyRegexRedactions(text: string, modes: PiiModes | undefined): GuardedText {
	return applyResolvedSpans(text, collectRegexRedactionSpans(text, modes), modes);
}

function collectRegexRedactionSpans(text: string, modes: PiiModes | undefined): ResolvedSpan[] {
	const encoder = new TextEncoder();
	const byteOffset = (index: number) => encoder.encode(text.slice(0, index)).length;
	const spans: ResolvedSpan[] = [];
	for (const category of redactModeCategories(modes)) {
		const categoryPattern = SERVER_CATEGORY_PATTERNS[category];
		if (!categoryPattern) continue;
		const pattern = globalPattern(categoryPattern);
		for (const match of text.matchAll(pattern)) {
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
 * Partition text into chunks the model can take (≤ maxBytes of UTF-8),
 * splitting at whitespace so values stay intact. Joining the chunks
 * reproduces the input exactly.
 */
export function chunkTextForDetection(text: string, maxBytes = MAX_DETECT_BYTES): string[] {
	const encoder = new TextEncoder();
	if (encoder.encode(text).length <= maxBytes) return [text];

	const chunks: string[] = [];
	let current = "";
	let currentBytes = 0;

	const push = () => {
		if (current) chunks.push(current);
		current = "";
		currentBytes = 0;
	};

	// split(/(\s+)/) partitions the string into word and whitespace pieces.
	for (const piece of text.split(/(\s+)/)) {
		if (!piece) continue;
		const pieceBytes = encoder.encode(piece).length;
		if (currentBytes + pieceBytes <= maxBytes) {
			current += piece;
			currentBytes += pieceBytes;
			continue;
		}
		push();
		if (pieceBytes <= maxBytes) {
			current = piece;
			currentBytes = pieceBytes;
			continue;
		}
		// A single run longer than the budget: hard-split at code points.
		for (const ch of piece) {
			const chBytes = encoder.encode(ch).length;
			if (currentBytes + chBytes > maxBytes) push();
			current += ch;
			currentBytes += chBytes;
		}
	}
	push();
	return chunks;
}

/**
 * Redact `redact`-mode PII from outbound text. The model stage fails open into
 * the deterministic regex stage; the server sanitizer remains the enforcement
 * backstop.
 */
export async function redactOutboundText(
	client: PrivacyFilterClient,
	modes: PiiModes | undefined,
	text: string,
	options: { modelEnabled?: boolean } = {},
): Promise<GuardedText> {
	if (text.length === 0) return { text, redacted: false };
	const labelToCategory = redactModeModelLabels(modes);
	let modelSpans: ResolvedSpan[] = [];
	if (options.modelEnabled !== false && labelToCategory.size > 0) {
		try {
			const encoder = new TextEncoder();
			let chunkByteOffset = 0;
			for (const chunk of chunkTextForDetection(text)) {
				if (chunk.trim()) {
					const spans = await client.detect(chunk);
					for (const span of spans) {
						const category = labelToCategory.get(normalizeModelLabel(span.category));
						if (!category) continue;
						modelSpans.push({
							category,
							start: chunkByteOffset + span.start,
							end: chunkByteOffset + span.end,
							source: "model",
						});
					}
				}
				chunkByteOffset += encoder.encode(chunk).length;
			}
		} catch {
			modelSpans = [];
		}
	}
	return applyResolvedSpans(text, [...collectRegexRedactionSpans(text, modes), ...modelSpans], modes);
}

export type ChatPermissionsSource = {
	getChatPermissions(chatId: string): Promise<{ modes?: PiiModes | null }>;
};

export type GuardedChatMessage = GuardedText & {
	/** False when permissions were unavailable and the text passed through raw. */
	filterActive: boolean;
	/** True when the model daemon was reachable and used as the first stage. */
	modelActive: boolean;
	/** True when local policy-aware regex redaction was available as the second stage. */
	regexActive: boolean;
};

/**
 * Guard one outbound chat message: fetch the caller's outbound PII modes for
 * the chat, run the model stage when reachable, then run local regex
 * redaction for redact-mode categories. If modes cannot be fetched, the text
 * passes through raw and the server remains the backstop.
 */
export async function guardChatMessage(
	api: ChatPermissionsSource,
	chatId: string,
	content: string,
	options: { client?: PrivacyFilterClient; healthTimeoutMs?: number } = {},
): Promise<GuardedChatMessage> {
	const client = options.client ?? new PrivacyFilterClient();
	const modes = await api
		.getChatPermissions(chatId)
		.then((result) => result.modes ?? undefined)
		.catch(() => undefined);
	if (!modes) return { text: content, redacted: false, filterActive: false, modelActive: false, regexActive: false };
	const modelActive = await client.health(options.healthTimeoutMs ?? 400);
	const guarded = await redactOutboundText(client, modes, content, { modelEnabled: modelActive });
	return { ...guarded, filterActive: true, modelActive, regexActive: true };
}

// ---------------------------------------------------------------------------
// Daemon lifecycle
// ---------------------------------------------------------------------------

export type PrivacyFilterDaemonState = {
	version: 1;
	pid: number;
	socketPath: string;
	binary: string;
	startedAt: string;
};

export function readDaemonState(): PrivacyFilterDaemonState | null {
	try {
		const parsed = JSON.parse(readFileSync(daemonStateFile(), "utf-8")) as Partial<PrivacyFilterDaemonState>;
		if (typeof parsed.pid !== "number" || typeof parsed.socketPath !== "string") return null;
		return {
			version: 1,
			pid: parsed.pid,
			socketPath: parsed.socketPath,
			binary: typeof parsed.binary === "string" ? parsed.binary : "",
			startedAt: typeof parsed.startedAt === "string" ? parsed.startedAt : "",
		};
	} catch {
		return null;
	}
}

function writeDaemonState(state: PrivacyFilterDaemonState) {
	mkdirSync(privacyFilterDir(), { recursive: true, mode: 0o700 });
	writeFileSync(daemonStateFile(), `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
}

function clearDaemonArtifacts() {
	for (const file of [daemonStateFile(), privacyFilterSocketPath()]) {
		try {
			unlinkSync(file);
		} catch {
			/* already gone */
		}
	}
}

export function processAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

function processCommand(pid: number): string | null {
	const result = spawnSync("ps", ["-p", String(pid), "-o", "command="], { encoding: "utf8" });
	if (result.status !== 0) return null;
	const command = result.stdout.trim();
	return command || null;
}

export function daemonCommandMatchesState(state: PrivacyFilterDaemonState, command: string | null): boolean {
	if (!command) return false;
	const invoked = basename(command.trim().split(/\s+/)[0] ?? "");
	const expected = basename(state.binary || "privacy-filter-serve");
	return invoked === expected && command.includes(state.socketPath);
}

function daemonStateMatchesProcess(state: PrivacyFilterDaemonState): boolean {
	return processAlive(state.pid) && daemonCommandMatchesState(state, processCommand(state.pid));
}

/** Locate privacy-filter-serve: env override → PATH → ~/.cargo/bin. */
export function resolvePrivacyFilterBinary(): string | null {
	const fromEnv = process.env[PRIVACY_FILTER_BIN_ENV];
	if (fromEnv) return existsSync(fromEnv) ? fromEnv : null;
	const fromPath = typeof Bun !== "undefined" ? Bun.which("privacy-filter-serve") : null;
	if (fromPath) return fromPath;
	const cargoBin = join(homedir(), ".cargo", "bin", "privacy-filter-serve");
	return existsSync(cargoBin) ? cargoBin : null;
}

export type PrivacyFilterAssets = {
	dir: string;
	modelPath: string;
	tokenizerPath: string;
	present: boolean;
};

function assetReady(path: string): boolean {
	try {
		const stats = statSync(path);
		return stats.isFile() && stats.size > 0;
	} catch {
		return false;
	}
}

export function privacyFilterModelAssets(): PrivacyFilterAssets {
	const dir = privacyFilterModelCacheDir();
	const modelPath = join(dir, PRIVACY_FILTER_MODEL_FILE);
	const tokenizerPath = join(dir, PRIVACY_FILTER_TOKENIZER_FILE);
	return { dir, modelPath, tokenizerPath, present: assetReady(modelPath) && assetReady(tokenizerPath) };
}

export type PrivacyFilterStatus = {
	healthy: boolean;
	pid: number | null;
	pidAlive: boolean;
	pidMatchesState: boolean;
	socketPath: string;
	binary: string | null;
	assets: PrivacyFilterAssets;
	startedAt: string | null;
	logFile: string;
};

export async function getPrivacyFilterStatus(client = new PrivacyFilterClient()): Promise<PrivacyFilterStatus> {
	const state = readDaemonState();
	const pidAlive = state ? processAlive(state.pid) : false;
	const pidMatchesState = state ? daemonCommandMatchesState(state, processCommand(state.pid)) : false;
	return {
		healthy: await client.health(),
		pid: state?.pid ?? null,
		pidAlive,
		pidMatchesState,
		socketPath: client.socketPath,
		binary: resolvePrivacyFilterBinary(),
		assets: privacyFilterModelAssets(),
		startedAt: state?.startedAt || null,
		logFile: privacyFilterLogFile(),
	};
}

export function readDaemonLogTail(maxBytes = 2000): string {
	try {
		const content = readFileSync(privacyFilterLogFile(), "utf-8");
		return content.slice(-maxBytes).trim();
	} catch {
		return "";
	}
}

export type StartPrivacyFilterOptions = {
	binary?: string;
	/** Explicit model/tokenizer paths, forwarded to the daemon (skips the asset cache). */
	modelPath?: string;
	tokenizerPath?: string;
	/** Run attached to the caller instead of detached (the caller owns the process). */
	foreground?: boolean;
	timeoutMs?: number;
};

export type StartPrivacyFilterResult = {
	started: boolean;
	alreadyRunning: boolean;
	pid: number;
	socketPath: string;
	logFile: string;
	/** Set in foreground mode so the caller can wait on / terminate the child. */
	child?: ChildProcess;
};

/**
 * Start the daemon and wait until it answers /health. Idempotent: a healthy
 * daemon (or one still loading under a live pid) is reused, never doubled.
 */
export async function startPrivacyFilterDaemon(
	options: StartPrivacyFilterOptions = {},
): Promise<StartPrivacyFilterResult> {
	const socketPath = privacyFilterSocketPath();
	const client = new PrivacyFilterClient(socketPath);
	const timeoutMs = options.timeoutMs ?? 30_000;
	const logFile = privacyFilterLogFile();

	const existing = readDaemonState();
	if (existing && processAlive(existing.pid)) {
		if (!daemonStateMatchesProcess(existing)) {
			clearDaemonArtifacts();
		} else {
			const healthy = (await client.health()) || (await waitForHealth(client, timeoutMs, () => false));
			if (healthy) {
				return { started: false, alreadyRunning: true, pid: existing.pid, socketPath, logFile };
			}
			throw new Error(
				`privacy-filter daemon (pid ${existing.pid}) is running but not responding on ${socketPath}. ` +
					`Try \`yello privacy-filter stop\` and start again.`,
			);
		}
	}
	if (!existing || !processAlive(existing.pid)) clearDaemonArtifacts();

	if (Buffer.byteLength(socketPath, "utf-8") > 100) {
		throw new Error(
			`Socket path is too long for a Unix socket (${socketPath}). Set YELLO_PRIVACY_FILTER_SOCKET to a shorter path.`,
		);
	}

	const binary = options.binary ?? resolvePrivacyFilterBinary();
	if (!binary) {
		throw new Error(
			`privacy-filter-serve not found. Install it with \`yello privacy-filter install\` ` +
				`or set ${PRIVACY_FILTER_BIN_ENV}.`,
		);
	}

	const args = ["--unix-socket", socketPath];
	if (options.modelPath || options.tokenizerPath) {
		if (!options.modelPath || !options.tokenizerPath) {
			throw new Error("modelPath and tokenizerPath must be provided together.");
		}
		args.push("--model", options.modelPath, "--tokenizer", options.tokenizerPath);
	} else {
		const assets = privacyFilterModelAssets();
		if (!assets.present) {
			throw new Error(
				`Model assets missing from ${assets.dir} (${PRIVACY_FILTER_MODEL_FILE}, ${PRIVACY_FILTER_TOKENIZER_FILE}). ` +
					`Provision them with \`yello privacy-filter install --model <path|url> --tokenizer <path|url>\`.`,
			);
		}
	}

	mkdirSync(privacyFilterDir(), { recursive: true, mode: 0o700 });
	const logFd = openSync(logFile, "a", 0o600);
	let child: ChildProcess;
	try {
		child = spawn(binary, args, {
			detached: !options.foreground,
			stdio: ["ignore", logFd, logFd],
		});
	} finally {
		closeSync(logFd);
	}
	// The spawn "error" event (e.g. ENOEXEC) otherwise crashes the process.
	const spawnFailure: { error: Error | null } = { error: null };
	child.on("error", (error) => {
		spawnFailure.error = error;
	});
	if (!options.foreground) child.unref();

	if (!child.pid) {
		throw new Error(`Failed to start ${binary}${spawnFailure.error ? `: ${spawnFailure.error.message}` : ""}`);
	}

	writeDaemonState({
		version: 1,
		pid: child.pid,
		socketPath,
		binary,
		startedAt: new Date().toISOString(),
	});

	const healthy = await waitForHealth(client, timeoutMs, () => child.exitCode !== null || spawnFailure.error !== null);
	if (!healthy) {
		if (child.exitCode === null && !spawnFailure.error) child.kill("SIGTERM");
		clearDaemonArtifacts();
		const tail = readDaemonLogTail();
		throw new Error(
			`privacy-filter daemon failed to become healthy within ${Math.round(timeoutMs / 1000)}s.` +
				(tail ? `\nLast log output (${logFile}):\n${tail}` : `\nSee ${logFile}.`),
		);
	}

	return {
		started: true,
		alreadyRunning: false,
		pid: child.pid,
		socketPath,
		logFile,
		child: options.foreground ? child : undefined,
	};
}

async function waitForHealth(client: PrivacyFilterClient, timeoutMs: number, aborted: () => boolean): Promise<boolean> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (aborted()) return false;
		if (await client.health(500)) return true;
		await new Promise((resolve) => setTimeout(resolve, 150));
	}
	return false;
}

export type StopPrivacyFilterResult = {
	stopped: boolean;
	wasRunning: boolean;
	pid: number | null;
};

/** Stop the daemon (SIGTERM, then SIGKILL after 5s) and clean up socket/state. */
export async function stopPrivacyFilterDaemon(): Promise<StopPrivacyFilterResult> {
	const state = readDaemonState();
	if (!state || !processAlive(state.pid)) {
		clearDaemonArtifacts();
		return { stopped: false, wasRunning: false, pid: state?.pid ?? null };
	}
	if (!daemonStateMatchesProcess(state)) {
		clearDaemonArtifacts();
		return { stopped: false, wasRunning: false, pid: state.pid };
	}

	process.kill(state.pid, "SIGTERM");
	const deadline = Date.now() + 5_000;
	while (Date.now() < deadline && processAlive(state.pid)) {
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	if (processAlive(state.pid)) process.kill(state.pid, "SIGKILL");

	clearDaemonArtifacts();
	return { stopped: true, wasRunning: true, pid: state.pid };
}
