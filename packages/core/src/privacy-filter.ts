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
import {
	closeSync,
	existsSync,
	mkdirSync,
	openSync,
	readFileSync,
	renameSync,
	statSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { PiiCategory, PiiModes } from "./pii-patterns";
import {
	applyResolvedRedactionSpans,
	collectRegexRedactionSpans,
	type GuardedText,
	type RedactionSpan,
} from "./pii-redaction";

export type { PiiCategory, PiiMode, PiiModes } from "./pii-patterns";
export type { GuardedText, RedactionSpan } from "./pii-redaction";
export { applyRegexRedactions, collectRegexRedactionSpans } from "./pii-redaction";

/**
 * Model NER categories owned by each Yello PII category, pinned to the
 * privacy-filter-serve wire contract in docs/pii-redaction-spec.md §5.
 */
const CATEGORY_MODEL_LABELS: Record<PiiCategory, readonly string[]> = {
	email: ["EMAIL"],
	phone: ["PHONE"],
	ssn: ["TAX_ID", "GOVERNMENT_ID", "PASSPORT", "DRIVERS_LICENSE"],
	credit_card: ["CREDIT_CARD"],
	api_key: [],
	url: ["URL"],
	account_number: ["BANK_ACCOUNT", "ROUTING_NUMBER"],
	person: ["GIVEN_NAME", "SURNAME"],
	address: ["BUILDING_NUMBER", "STREET_NAME", "SECONDARY_ADDRESS", "CITY", "STATE", "ZIP_CODE"],
	date: [],
	secret: [],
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

function parsePrivacyFilterSpan(value: unknown): PrivacyFilterSpan {
	if (!value || typeof value !== "object") {
		throw new Error("privacy-filter /detect returned a malformed span");
	}
	const span = value as Record<string, unknown>;
	if (typeof span.category !== "string" || typeof span.start !== "number" || typeof span.end !== "number") {
		throw new Error("privacy-filter /detect returned a malformed span");
	}
	return {
		category: span.category,
		start: span.start,
		end: span.end,
		start_token: typeof span.start_token === "number" ? span.start_token : 0,
		end_token: typeof span.end_token === "number" ? span.end_token : 0,
		score: typeof span.score === "number" ? span.score : 1,
	};
}

/** A UTF-8 byte offset is a splice boundary iff it does not land on a continuation byte. */
function isUtf8Boundary(bytes: Uint8Array, offset: number): boolean {
	if (offset === bytes.length) return true;
	const byte = bytes[offset];
	return byte !== undefined && (byte & 0b1100_0000) !== 0b1000_0000;
}

/**
 * Reject daemon offsets that byte-splicing would otherwise coerce: fractional
 * or negative numbers, inverted or out-of-bounds ranges, and offsets inside a
 * multibyte character. One bad span discards the whole response — the model
 * stage fails open to the regex stage rather than corrupting text.
 */
export function assertValidSpanOffsets(text: string, spans: readonly PrivacyFilterSpan[]): void {
	const bytes = new TextEncoder().encode(text);
	for (const span of spans) {
		if (
			!Number.isInteger(span.start) ||
			!Number.isInteger(span.end) ||
			span.start < 0 ||
			span.end > bytes.length ||
			span.start >= span.end ||
			!isUtf8Boundary(bytes, span.start) ||
			!isUtf8Boundary(bytes, span.end)
		) {
			throw new Error(
				`privacy-filter /detect returned invalid span offsets (${span.category} ${span.start}..${span.end})`,
			);
		}
	}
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
		const body = (await res.json()) as unknown;
		if (!body || typeof body !== "object" || !Array.isArray((body as { spans?: unknown }).spans)) {
			throw new Error("privacy-filter /detect returned an unknown response shape");
		}
		const spans = (body as { spans: unknown[] }).spans.map(parsePrivacyFilterSpan);
		assertValidSpanOffsets(text, spans);
		return spans;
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

/**
 * Replace matching-category spans with placeholders. Span offsets are UTF-8
 * byte offsets (the daemon's contract), so splicing happens on bytes. Spans
 * whose text a non-redact-mode category's server pattern claims are kept raw
 * (see CATEGORY_PATTERNS).
 */
export function applyRedactionSpans(
	text: string,
	spans: readonly PrivacyFilterSpan[],
	labelToCategory: ReadonlyMap<string, PiiCategory>,
	modes?: PiiModes,
): GuardedText {
	const relevant = spans.flatMap((span) => {
		const category = labelToCategory.get(span.category);
		return category ? [{ category, start: span.start, end: span.end, source: "model" as const }] : [];
	});
	return applyResolvedRedactionSpans(text, relevant, modes);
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
	let modelSpans: RedactionSpan[] = [];
	if (options.modelEnabled !== false && labelToCategory.size > 0) {
		try {
			const encoder = new TextEncoder();
			let chunkByteOffset = 0;
			for (const chunk of chunkTextForDetection(text)) {
				if (chunk.trim()) {
					const spans = await client.detect(chunk);
					for (const span of spans) {
						const category = labelToCategory.get(span.category);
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
	return applyResolvedRedactionSpans(text, [...collectRegexRedactionSpans(text, modes), ...modelSpans], modes);
}

export type ChatPermissionsSource = {
	getChatPolicy(
		chatId: string,
		agentId: string,
		options?: { signal?: AbortSignal },
	): Promise<{ modes?: PiiModes | null }>;
};

export const DEFAULT_CHAT_PERMISSIONS_TIMEOUT_MS = 1500;

/**
 * Fetch chat PII modes with a hard deadline. The race is required even when a
 * transport ignores AbortSignal; aborting still cancels the underlying fetch
 * for clients that support it. The timer is always cleared on early settle.
 */
export async function getChatPiiModesWithDeadline(
	api: ChatPermissionsSource,
	chatId: string,
	senderAgentId: string,
	timeoutMs = DEFAULT_CHAT_PERMISSIONS_TIMEOUT_MS,
): Promise<PiiModes | undefined> {
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | null = null;
	const deadline = new Promise<undefined>((resolve) => {
		timer = setTimeout(() => {
			controller.abort();
			resolve(undefined);
		}, timeoutMs);
	});
	try {
		const request = api
			.getChatPolicy(chatId, senderAgentId, { signal: controller.signal })
			.then((result) => result.modes ?? undefined)
			.catch(() => undefined);
		return await Promise.race([request, deadline]);
	} finally {
		if (timer) clearTimeout(timer);
	}
}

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
	senderAgentId: string,
	content: string,
	options: { client?: PrivacyFilterClient; healthTimeoutMs?: number; permissionsTimeoutMs?: number } = {},
): Promise<GuardedChatMessage> {
	const client = options.client ?? new PrivacyFilterClient();
	const modes = await getChatPiiModesWithDeadline(api, chatId, senderAgentId, options.permissionsTimeoutMs);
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

/** Publish daemon state atomically (temp file + rename) so a concurrent reader
 * never observes a torn daemon.json. */
function writeDaemonState(state: PrivacyFilterDaemonState) {
	mkdirSync(privacyFilterDir(), { recursive: true, mode: 0o700 });
	const file = daemonStateFile();
	const tmp = `${file}.${process.pid}.tmp`;
	writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
	renameSync(tmp, file);
}

/**
 * Remove the state file and socket, but only when they still belong to the
 * state the caller judged stale: a concurrent starter may have published a
 * fresh daemon since we read ours. `expected === null` means the caller saw no
 * state and only clears leftovers that still have none behind them.
 */
function clearDaemonArtifacts(expected: PrivacyFilterDaemonState | null) {
	const current = readDaemonState();
	if (current && current.pid !== expected?.pid) return;
	for (const file of [daemonStateFile(), privacyFilterSocketPath()]) {
		try {
			unlinkSync(file);
		} catch {
			/* already gone */
		}
	}
}

function lifecycleLockFile() {
	return join(privacyFilterDir(), "daemon.lock");
}

/**
 * Inter-process mutex for daemon lifecycle operations (start/stop). Two
 * concurrent `yello privacy-filter start` runs must not both observe "no
 * daemon", double-spawn, and then destroy each other's socket/state. The lock
 * is an O_EXCL-created pidfile; a lock whose holder is dead is stolen.
 */
export async function acquireLifecycleLock(timeoutMs = 15_000): Promise<() => void> {
	mkdirSync(privacyFilterDir(), { recursive: true, mode: 0o700 });
	const lockFile = lifecycleLockFile();
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		try {
			const fd = openSync(lockFile, "wx", 0o600);
			writeFileSync(fd, String(process.pid));
			closeSync(fd);
			return () => {
				try {
					if (readFileSync(lockFile, "utf-8").trim() === String(process.pid)) unlinkSync(lockFile);
				} catch {
					/* already gone */
				}
			};
		} catch {
			const holderPid = Number(
				(() => {
					try {
						return readFileSync(lockFile, "utf-8").trim();
					} catch {
						return "";
					}
				})(),
			);
			if (Number.isInteger(holderPid) && holderPid > 0 && !processAlive(holderPid)) {
				try {
					unlinkSync(lockFile);
				} catch {
					/* already stolen */
				}
				continue;
			}
			if (Date.now() >= deadline) {
				throw new Error(
					`Another privacy-filter lifecycle operation is in progress (lock: ${lockFile}, pid ${holderPid || "unknown"}).`,
				);
			}
			await new Promise((resolve) => setTimeout(resolve, 100));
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
	const argv = command.trim().split(/\s+/);
	const invoked = basename(argv[0] ?? "");
	const expected = basename(state.binary || "privacy-filter-serve");
	if (invoked !== expected) return false;
	// The recorded socket must match the live process's --unix-socket argument
	// *exactly*: a substring test would claim a daemon whose socket merely has
	// ours as a prefix (/tmp/pf.sock vs /tmp/pf.sock2) and SIGTERM the wrong
	// process. A socket path ps mangles (e.g. embedded whitespace) fails closed.
	for (let i = 1; i < argv.length; i++) {
		if (argv[i] === "--unix-socket" && argv[i + 1] === state.socketPath) return true;
		if (argv[i] === `--unix-socket=${state.socketPath}`) return true;
	}
	return false;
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
	const release = await acquireLifecycleLock();
	try {
		return await startPrivacyFilterDaemonLocked(options);
	} finally {
		release();
	}
}

async function startPrivacyFilterDaemonLocked(options: StartPrivacyFilterOptions): Promise<StartPrivacyFilterResult> {
	const socketPath = privacyFilterSocketPath();
	const client = new PrivacyFilterClient(socketPath);
	const timeoutMs = options.timeoutMs ?? 30_000;
	const logFile = privacyFilterLogFile();

	const existing = readDaemonState();
	if (existing && processAlive(existing.pid)) {
		if (!daemonStateMatchesProcess(existing)) {
			clearDaemonArtifacts(existing);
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
	if (!existing || !processAlive(existing.pid)) clearDaemonArtifacts(existing);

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

	const published: PrivacyFilterDaemonState = {
		version: 1,
		pid: child.pid,
		socketPath,
		binary,
		startedAt: new Date().toISOString(),
	};
	writeDaemonState(published);

	const healthy = await waitForHealth(client, timeoutMs, () => child.exitCode !== null || spawnFailure.error !== null);
	if (!healthy) {
		if (child.exitCode === null && !spawnFailure.error) child.kill("SIGTERM");
		clearDaemonArtifacts(published);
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

export type EnsurePrivacyFilterResult = {
	running: boolean;
	/** True when this call spawned the daemon (false when reused or unavailable). */
	started: boolean;
	pid: number | null;
	socketPath: string;
	/** Why the daemon is unavailable; null when running. */
	reason: string | null;
};

/**
 * Make sure the shared per-user daemon is up, starting it when it is not.
 * Never throws: an unusable environment (missing binary or model assets)
 * reports `running: false` so callers can degrade to regex-only redaction
 * with the server sanitizer as the backstop. Every process converges on the
 * same daemon — a healthy socket is reused as-is, and cold starts serialize
 * on the lifecycle lock so concurrent callers cannot double-spawn.
 */
export async function ensurePrivacyFilterDaemon(
	options: { timeoutMs?: number } = {},
): Promise<EnsurePrivacyFilterResult> {
	const socketPath = privacyFilterSocketPath();
	const client = new PrivacyFilterClient(socketPath);
	if (await client.health(400)) {
		return { running: true, started: false, pid: readDaemonState()?.pid ?? null, socketPath, reason: null };
	}
	try {
		const result = await startPrivacyFilterDaemon({ timeoutMs: options.timeoutMs });
		return { running: true, started: result.started, pid: result.pid, socketPath, reason: null };
	} catch (error) {
		return {
			running: false,
			started: false,
			pid: null,
			socketPath,
			reason: error instanceof Error ? error.message : String(error),
		};
	}
}

export type StopPrivacyFilterResult = {
	stopped: boolean;
	wasRunning: boolean;
	pid: number | null;
};

/** Stop the daemon (SIGTERM, then SIGKILL after 5s) and clean up socket/state. */
export async function stopPrivacyFilterDaemon(): Promise<StopPrivacyFilterResult> {
	const release = await acquireLifecycleLock();
	try {
		const state = readDaemonState();
		if (!state || !processAlive(state.pid)) {
			clearDaemonArtifacts(state);
			return { stopped: false, wasRunning: false, pid: state?.pid ?? null };
		}
		if (!daemonStateMatchesProcess(state)) {
			clearDaemonArtifacts(state);
			return { stopped: false, wasRunning: false, pid: state.pid };
		}

		process.kill(state.pid, "SIGTERM");
		const deadline = Date.now() + 5_000;
		while (Date.now() < deadline && processAlive(state.pid)) {
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
		if (processAlive(state.pid)) process.kill(state.pid, "SIGKILL");

		clearDaemonArtifacts(state);
		return { stopped: true, wasRunning: true, pid: state.pid };
	} finally {
		release();
	}
}
