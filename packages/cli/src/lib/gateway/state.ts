import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readFileSync,
	readlinkSync,
	realpathSync,
	renameSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { RunnerKind } from "./runners.js";

/** Durable reply state. Content has already passed the on-device privacy guard. */
export type GatewayPendingReply = {
	clientMessageId: string;
	content: string;
	lastSeqNum: number;
	sessionId: string | null;
};

export type GatewayChatState = {
	runtime: RunnerKind;
	sessionId: string | null;
	lastSeqNum: number;
	pendingReply: GatewayPendingReply | null;
	updatedAt: string;
};

export type GatewayState = {
	version: 3;
	agentUserId: string;
	chats: Record<string, GatewayChatState>;
};

export type GatewayProcessIdentity = {
	version: 1;
	pid: number;
	agentUserId: string;
	workdir: string;
	command: string;
	processStartedAt: string;
	startedAt: string;
};

export type GatewayProcessEvidence = {
	command: string;
	processStartedAt: string;
	workdir: string;
};

export type GatewayProcessIdentityRead =
	| { status: "missing" }
	| { status: "invalid" }
	| { status: "valid"; identity: GatewayProcessIdentity };

export type GatewayProcessStatus = "verified" | "dead" | "ambiguous";

export type GatewayStateSummary = {
	chatCount: number;
	sessions: Array<{
		chatId: string;
		runtime: RunnerKind;
		hasSession: boolean;
		lastSeqNum: number;
	}>;
};

function gatewayDir(dir: string) {
	return join(dir, ".yello", "gateway");
}

export function gatewayStatePath(dir: string, agentUserId: string) {
	return join(gatewayDir(dir), `state-${agentUserId}.json`);
}

export function gatewayPidPath(dir: string, agentUserId: string) {
	return join(gatewayDir(dir), `gateway-${agentUserId}.pid`);
}

export function gatewayStartLockPath(dir: string, agentUserId: string) {
	return join(gatewayDir(dir), `gateway-${agentUserId}.starting`);
}

export function gatewayLogPath(dir: string, agentUserId: string) {
	return join(gatewayDir(dir), `gateway-${agentUserId}.log`);
}

function emptyGatewayState(agentUserId: string): GatewayState {
	return {
		version: 3,
		agentUserId,
		chats: {},
	};
}

function ensureGatewayDir(path: string) {
	mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
	try {
		chmodSync(dirname(path), 0o700);
	} catch {
		/* ignore */
	}
}

function canonicalWorkdir(path: string) {
	try {
		return realpathSync(path);
	} catch {
		return resolve(path);
	}
}

function isGatewayChatState(value: unknown): value is GatewayChatState {
	if (!value || typeof value !== "object") return false;
	const entry = value as Partial<GatewayChatState>;
	return (
		(entry.runtime === "claude" || entry.runtime === "codex") &&
		(entry.sessionId === null || typeof entry.sessionId === "string") &&
		typeof entry.lastSeqNum === "number" &&
		Number.isFinite(entry.lastSeqNum) &&
		(entry.pendingReply === undefined || entry.pendingReply === null || isGatewayPendingReply(entry.pendingReply)) &&
		typeof entry.updatedAt === "string"
	);
}

function isGatewayPendingReply(value: unknown): value is GatewayPendingReply {
	if (!value || typeof value !== "object") return false;
	const reply = value as Partial<GatewayPendingReply>;
	return (
		typeof reply.clientMessageId === "string" &&
		typeof reply.content === "string" &&
		typeof reply.lastSeqNum === "number" &&
		Number.isFinite(reply.lastSeqNum) &&
		(reply.sessionId === null || typeof reply.sessionId === "string")
	);
}

function normalizeGatewayState(value: unknown, agentUserId: string): GatewayState {
	if (!value || typeof value !== "object") return emptyGatewayState(agentUserId);
	const state = value as { version?: number; agentUserId?: unknown; chats?: unknown };
	if (state.version !== 3 || state.agentUserId !== agentUserId || !state.chats || typeof state.chats !== "object") {
		return emptyGatewayState(agentUserId);
	}

	const chats: Record<string, GatewayChatState> = {};
	for (const [chatId, entry] of Object.entries(state.chats)) {
		if (isGatewayChatState(entry)) chats[chatId] = { ...entry, pendingReply: entry.pendingReply ?? null };
	}
	return {
		version: 3,
		agentUserId,
		chats,
	};
}

export function loadGatewayState(dir: string, agentUserId: string): GatewayState {
	const path = gatewayStatePath(dir, agentUserId);
	if (!existsSync(path)) return emptyGatewayState(agentUserId);
	try {
		const parsed: unknown = JSON.parse(readFileSync(path, "utf-8"));
		const normalized = normalizeGatewayState(parsed, agentUserId);
		if (JSON.stringify(parsed) !== JSON.stringify(normalized)) saveGatewayState(dir, normalized);
		return normalized;
	} catch {
		const empty = emptyGatewayState(agentUserId);
		saveGatewayState(dir, empty);
		return empty;
	}
}

export function saveGatewayState(dir: string, state: GatewayState) {
	const path = gatewayStatePath(dir, state.agentUserId);
	ensureGatewayDir(path);
	const tempPath = `${path}.${process.pid}.${crypto.randomUUID()}.tmp`;
	writeFileSync(tempPath, JSON.stringify(state, null, 2), { encoding: "utf-8", mode: 0o600 });
	try {
		chmodSync(tempPath, 0o600);
	} catch {
		/* ignore */
	}
	renameSync(tempPath, path);
	try {
		chmodSync(path, 0o600);
	} catch {
		/* ignore */
	}
}

export function summarizeGatewayState(state: GatewayState): GatewayStateSummary {
	const sessions = Object.entries(state.chats)
		.map(([chatId, entry]) => ({
			chatId,
			runtime: entry.runtime,
			hasSession: !!entry.sessionId,
			lastSeqNum: entry.lastSeqNum,
		}))
		.sort((a, b) => a.chatId.localeCompare(b.chatId));
	return {
		chatCount: sessions.length,
		sessions,
	};
}

export class GatewayStateStore {
	readonly dir: string;
	readonly agentUserId: string;
	readonly runtime: RunnerKind;
	#state: GatewayState;

	constructor(input: { dir: string; agentUserId: string; runtime: RunnerKind }) {
		this.dir = input.dir;
		this.agentUserId = input.agentUserId;
		this.runtime = input.runtime;
		this.#state = loadGatewayState(input.dir, input.agentUserId);
	}

	get state(): GatewayState {
		return this.#state;
	}

	getChat(chatId: string): GatewayChatState | null {
		const entry = this.#state.chats[chatId];
		if (!entry) return null;
		if (entry.runtime === this.runtime) return entry;

		const resetEntry: GatewayChatState = {
			runtime: this.runtime,
			sessionId: null,
			lastSeqNum: entry.lastSeqNum,
			// The prepared reply is runtime-independent and must be delivered with
			// its original idempotency key. Only the old runner session is discarded.
			pendingReply: entry.pendingReply ? { ...entry.pendingReply, sessionId: null } : null,
			updatedAt: new Date().toISOString(),
		};
		this.#state.chats[chatId] = resetEntry;
		this.flush();
		return resetEntry;
	}

	updateChat(chatId: string, patch: Partial<Omit<GatewayChatState, "runtime" | "updatedAt">>) {
		const existing = this.getChat(chatId);
		const next: GatewayChatState = {
			runtime: this.runtime,
			sessionId: patch.sessionId ?? existing?.sessionId ?? null,
			lastSeqNum: patch.lastSeqNum ?? existing?.lastSeqNum ?? -1,
			pendingReply: patch.pendingReply === undefined ? (existing?.pendingReply ?? null) : patch.pendingReply,
			updatedAt: new Date().toISOString(),
		};
		this.#state.chats[chatId] = next;
		this.flush();
		return next;
	}

	flush() {
		saveGatewayState(this.dir, this.#state);
	}
}

export function readGatewayProcessIdentity(path: string): GatewayProcessIdentityRead {
	try {
		if (!existsSync(path)) return { status: "missing" };
		const value = JSON.parse(readFileSync(path, "utf-8")) as Partial<GatewayProcessIdentity>;
		if (
			value.version !== 1 ||
			typeof value.pid !== "number" ||
			!Number.isInteger(value.pid) ||
			value.pid <= 0 ||
			typeof value.agentUserId !== "string" ||
			typeof value.workdir !== "string" ||
			typeof value.command !== "string" ||
			typeof value.processStartedAt !== "string" ||
			typeof value.startedAt !== "string"
		) {
			return { status: "invalid" };
		}
		return { status: "valid", identity: value as GatewayProcessIdentity };
	} catch {
		return { status: "invalid" };
	}
}

export function writeGatewayProcessIdentity(path: string, identity: GatewayProcessIdentity) {
	ensureGatewayDir(path);
	writeFileSync(path, `${JSON.stringify(identity, null, 2)}\n`, {
		encoding: "utf-8",
		mode: 0o600,
		flag: "wx",
	});
	try {
		chmodSync(path, 0o600);
	} catch {
		/* ignore */
	}
}

export function removeGatewayProcessIdentity(path: string, expected: GatewayProcessIdentity) {
	try {
		const result = readGatewayProcessIdentity(path);
		if (result.status !== "valid") return false;
		const current = result.identity;
		if (
			current.pid !== expected.pid ||
			current.agentUserId !== expected.agentUserId ||
			current.workdir !== expected.workdir ||
			current.command !== expected.command ||
			current.processStartedAt !== expected.processStartedAt ||
			current.startedAt !== expected.startedAt
		) {
			return false;
		}
		unlinkSync(path);
		return true;
	} catch {
		return false;
	}
}

/** Serialize all starts. A reservation is reclaimed only when its owner is proven dead. */
export function acquireGatewayStartLock(path: string): () => void {
	ensureGatewayDir(path);
	for (let attempt = 0; attempt < 2; attempt += 1) {
		const token = crypto.randomUUID();
		try {
			writeFileSync(
				path,
				`${JSON.stringify({ version: 1, token, pid: process.pid, createdAt: new Date().toISOString() })}\n`,
				{
					encoding: "utf-8",
					mode: 0o600,
					flag: "wx",
				},
			);
			let released = false;
			return () => {
				if (released) return;
				released = true;
				try {
					const reservation = JSON.parse(readFileSync(path, "utf-8")) as { token?: unknown };
					if (reservation.token === token) unlinkSync(path);
				} catch {
					/* ignore */
				}
			};
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
			let ownerPid: number | null = null;
			try {
				const reservation = JSON.parse(readFileSync(path, "utf-8")) as {
					version?: unknown;
					pid?: unknown;
				};
				if (reservation.version === 1 && Number.isInteger(reservation.pid) && Number(reservation.pid) > 0) {
					ownerPid = Number(reservation.pid);
				}
			} catch {
				/* handled below */
			}
			if (ownerPid === null) {
				throw new Error(
					`Gateway startup reservation is invalid at ${path}. Remove it manually after verification.`,
				);
			}
			if (isPidAlive(ownerPid)) {
				throw new Error(`Gateway startup is already in progress (pid ${ownerPid}).`);
			}
			try {
				unlinkSync(path);
			} catch {
				/* another contender may already have reclaimed it */
			}
		}
	}
	throw new Error("Could not reserve gateway startup.");
}

function processEvidence(pid: number): GatewayProcessEvidence | null {
	const ps = spawnSync("ps", ["-p", String(pid), "-o", "lstart=", "-o", "command="], { encoding: "utf8" });
	if (ps.status !== 0) return null;
	const line = ps.stdout.trim();
	const match = line.match(/^(.{24})\s+(.+)$/);
	if (!match?.[1] || !match[2]) return null;
	let workdir: string | null = null;
	try {
		workdir = readlinkSync(`/proc/${pid}/cwd`);
	} catch {
		const lsof = spawnSync("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"], { encoding: "utf8" });
		workdir =
			lsof.stdout
				.split("\n")
				.find((entry) => entry.startsWith("n"))
				?.slice(1) ?? null;
	}
	if (!workdir) return null;
	return { processStartedAt: match[1].trim(), command: match[2].trim(), workdir: canonicalWorkdir(workdir) };
}

export function gatewayProcessIdentityMatches(
	identity: GatewayProcessIdentity,
	evidence: GatewayProcessEvidence | null,
	agentUserId: string,
	workdir: string,
) {
	return (
		identity.agentUserId === agentUserId &&
		canonicalWorkdir(identity.workdir) === canonicalWorkdir(workdir) &&
		evidence !== null &&
		evidence.processStartedAt === identity.processStartedAt &&
		evidence.command === identity.command &&
		canonicalWorkdir(evidence.workdir) === canonicalWorkdir(identity.workdir) &&
		/(^|\s)gateway(\s|$)/.test(evidence.command)
	);
}

export function captureGatewayProcessIdentity(pid: number, agentUserId: string, workdir: string) {
	const evidence = processEvidence(pid);
	if (!evidence || !/(^|\s)gateway(\s|$)/.test(evidence.command)) return null;
	if (canonicalWorkdir(evidence.workdir) !== canonicalWorkdir(workdir)) return null;
	return {
		version: 1,
		pid,
		agentUserId,
		workdir: canonicalWorkdir(evidence.workdir),
		command: evidence.command,
		processStartedAt: evidence.processStartedAt,
		startedAt: new Date().toISOString(),
	} satisfies GatewayProcessIdentity;
}

export function isGatewayProcess(identity: GatewayProcessIdentity, agentUserId: string, workdir: string) {
	return gatewayProcessStatus(identity, agentUserId, workdir) === "verified";
}

export function classifyGatewayProcess(
	identity: GatewayProcessIdentity,
	input: { alive: boolean; evidence: GatewayProcessEvidence | null; agentUserId: string; workdir: string },
): GatewayProcessStatus {
	if (!input.alive) return "dead";
	if (!input.evidence) return "ambiguous";
	if (
		identity.agentUserId !== input.agentUserId ||
		canonicalWorkdir(identity.workdir) !== canonicalWorkdir(input.workdir)
	) {
		return "ambiguous";
	}
	if (input.evidence.processStartedAt !== identity.processStartedAt) return "dead";
	return gatewayProcessIdentityMatches(identity, input.evidence, input.agentUserId, input.workdir)
		? "verified"
		: "ambiguous";
}

export function gatewayProcessStatus(
	identity: GatewayProcessIdentity,
	agentUserId: string,
	workdir: string,
): GatewayProcessStatus {
	const alive = isPidAlive(identity.pid);
	return classifyGatewayProcess(identity, {
		alive,
		evidence: alive ? processEvidence(identity.pid) : null,
		agentUserId,
		workdir,
	});
}

export function isPidAlive(pid: number) {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}
