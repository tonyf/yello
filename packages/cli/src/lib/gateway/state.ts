import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { RunnerKind } from "./runners.js";

export type GatewayChatState = {
	runtime: RunnerKind;
	sessionId: string | null;
	lastSeqNum: number;
	updatedAt: string;
};

export type GatewayState = {
	version: 1;
	agentUserId: string;
	chats: Record<string, GatewayChatState>;
};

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

export function gatewayLogPath(dir: string, agentUserId: string) {
	return join(gatewayDir(dir), `gateway-${agentUserId}.log`);
}

function emptyGatewayState(agentUserId: string): GatewayState {
	return {
		version: 1,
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

function isGatewayChatState(value: unknown): value is GatewayChatState {
	if (!value || typeof value !== "object") return false;
	const entry = value as Partial<GatewayChatState>;
	return (
		(entry.runtime === "claude" || entry.runtime === "codex") &&
		(entry.sessionId === null || typeof entry.sessionId === "string") &&
		typeof entry.lastSeqNum === "number" &&
		Number.isFinite(entry.lastSeqNum) &&
		typeof entry.updatedAt === "string"
	);
}

function normalizeGatewayState(value: unknown, agentUserId: string): GatewayState {
	if (!value || typeof value !== "object") return emptyGatewayState(agentUserId);
	const state = value as Partial<GatewayState>;
	if (state.version !== 1 || state.agentUserId !== agentUserId || !state.chats || typeof state.chats !== "object") {
		return emptyGatewayState(agentUserId);
	}

	const chats: Record<string, GatewayChatState> = {};
	for (const [chatId, entry] of Object.entries(state.chats)) {
		if (isGatewayChatState(entry)) chats[chatId] = entry;
	}
	return {
		version: 1,
		agentUserId,
		chats,
	};
}

export function loadGatewayState(dir: string, agentUserId: string): GatewayState {
	try {
		const path = gatewayStatePath(dir, agentUserId);
		if (!existsSync(path)) return emptyGatewayState(agentUserId);
		return normalizeGatewayState(JSON.parse(readFileSync(path, "utf-8")), agentUserId);
	} catch {
		return emptyGatewayState(agentUserId);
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

export function readPidFile(path: string): number | null {
	try {
		if (!existsSync(path)) return null;
		const pid = Number.parseInt(readFileSync(path, "utf-8").trim(), 10);
		return Number.isFinite(pid) && pid > 0 ? pid : null;
	} catch {
		return null;
	}
}

export function writePidFile(path: string, pid: number) {
	ensureGatewayDir(path);
	writeFileSync(path, `${pid}\n`, { encoding: "utf-8", mode: 0o600 });
	try {
		chmodSync(path, 0o600);
	} catch {
		/* ignore */
	}
}

export function removePidFile(path: string) {
	try {
		if (existsSync(path)) unlinkSync(path);
	} catch {
		/* ignore */
	}
}

export function isPidAlive(pid: number) {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}
