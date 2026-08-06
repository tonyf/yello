import { randomUUID } from "node:crypto";
import { broadcastPresenceInvalidation } from "./fanout";
import {
	logPresenceDegraded,
	type PresenceAdapter,
	type PresenceSessionRecord,
	type PresenceState,
	type PresenceStoreOptions,
	RedisPresenceAdapter,
} from "./store";

/**
 * Session lifecycle and snapshot projection. Agents hold short leases that
 * heartbeat renewals keep alive; watchers see one aggregated snapshot per
 * agent. Persistence goes through the adapter seam so tests can swap Redis
 * for an in-memory store.
 */

export type PresencePublicStatus = "online" | "offline" | "unknown";

export type PresenceSnapshot = {
	agentId: string;
	status: PresencePublicStatus;
	state: PresenceState | null;
};

export type PresenceSnapshotResponse = {
	available: boolean;
	asOf: string;
	snapshots: PresenceSnapshot[];
};

export type PresenceLease = {
	sessionId: string;
	expiresAt: string;
	ttlSeconds: number;
	heartbeatIntervalSeconds: number;
};

const DEFAULT_LEASE_TTL_SECONDS = 60;
const DEFAULT_HEARTBEAT_SECONDS = 20;
const DEFAULT_MAX_SESSIONS_PER_AGENT = 8;
const DEFAULT_KEY_TTL_SECONDS = 5 * 60;

export const PRESENCE_LEASE_TTL_SECONDS = positiveInt(
	process.env.PRESENCE_LEASE_TTL_SECONDS,
	DEFAULT_LEASE_TTL_SECONDS,
);
export const PRESENCE_HEARTBEAT_INTERVAL_SECONDS = positiveInt(
	process.env.PRESENCE_HEARTBEAT_INTERVAL_SECONDS,
	DEFAULT_HEARTBEAT_SECONDS,
);
export const PRESENCE_MAX_SESSIONS_PER_AGENT = positiveInt(
	process.env.PRESENCE_MAX_SESSIONS_PER_AGENT,
	DEFAULT_MAX_SESSIONS_PER_AGENT,
);
export const PRESENCE_KEY_TTL_SECONDS = positiveInt(process.env.PRESENCE_KEY_TTL_SECONDS, DEFAULT_KEY_TTL_SECONDS);

let adapterOverride: PresenceAdapter | null = null;

export function createPresenceSession(input: {
	agentId: string;
	state?: PresenceState;
	nowMs?: number;
}): Promise<PresenceLease> {
	const nowMs = input.nowMs ?? Date.now();
	return upsertPresenceSession({
		sessionId: randomUUID(),
		agentId: input.agentId,
		state: input.state,
		createdAtMs: nowMs,
		nowMs,
	});
}

export async function upsertPresenceSession(input: {
	sessionId: string;
	agentId: string;
	state?: PresenceState;
	createdAtMs?: number;
	nowMs?: number;
}): Promise<PresenceLease> {
	const nowMs = input.nowMs ?? Date.now();
	const expiresAtMs = nowMs + PRESENCE_LEASE_TTL_SECONDS * 1000;
	const record: PresenceSessionRecord = {
		sessionId: input.sessionId,
		agentId: input.agentId,
		state: input.state ?? "active",
		createdAtMs: input.createdAtMs ?? nowMs,
		updatedAtMs: nowMs,
		expiresAtMs,
	};

	const upsertResult = await getPresenceAdapter().upsertSession(record, storeOptions());
	if (upsertResult?.changed !== false) {
		broadcastPresenceInvalidation({ agentId: input.agentId, atMs: nowMs, source: "local" });
	}

	return {
		sessionId: input.sessionId,
		expiresAt: new Date(expiresAtMs).toISOString(),
		ttlSeconds: PRESENCE_LEASE_TTL_SECONDS,
		heartbeatIntervalSeconds: PRESENCE_HEARTBEAT_INTERVAL_SECONDS,
	};
}

export async function deletePresenceSession(input: { sessionId: string; agentId: string; nowMs?: number }) {
	const nowMs = input.nowMs ?? Date.now();
	const deleteResult = await getPresenceAdapter().deleteSession(
		{ sessionId: input.sessionId, agentId: input.agentId, nowMs },
		storeOptions(),
	);
	if (deleteResult?.changed !== false) {
		broadcastPresenceInvalidation({ agentId: input.agentId, atMs: nowMs, source: "local" });
	}
}

export async function queryPresenceSnapshots(input: {
	agentIds: string[];
	nowMs?: number;
}): Promise<PresenceSnapshotResponse> {
	const nowMs = input.nowMs ?? Date.now();
	const agentIds = dedupeBoundedAgentIds(input.agentIds);

	try {
		const sessionsByAgent = await getPresenceAdapter().readAgentsSessions({ agentIds, nowMs }, storeOptions());
		return {
			available: true,
			asOf: new Date(nowMs).toISOString(),
			snapshots: projectPresenceSnapshots({ agentIds, sessionsByAgent, available: true }),
		};
	} catch (error) {
		logPresenceDegraded("query", error);
		return {
			available: false,
			asOf: new Date(nowMs).toISOString(),
			snapshots: projectPresenceSnapshots({ agentIds, sessionsByAgent: new Map(), available: false }),
		};
	}
}

export function projectPresenceSnapshots(input: {
	agentIds: string[];
	sessionsByAgent: Map<string, PresenceSessionRecord[]>;
	available: boolean;
}): PresenceSnapshot[] {
	return input.agentIds.map((agentId) => {
		if (!input.available) return { agentId, status: "unknown", state: null };
		const sessions = input.sessionsByAgent.get(agentId) ?? [];
		if (sessions.length === 0) return { agentId, status: "offline", state: null };
		return { agentId, status: "online", state: pickVisibleState(sessions) };
	});
}

export function setPresenceAdapterForTest(adapter: PresenceAdapter | null) {
	adapterOverride = adapter;
}

function getPresenceAdapter(): PresenceAdapter {
	return adapterOverride ?? new RedisPresenceAdapter();
}

function storeOptions(): PresenceStoreOptions {
	return {
		ttlSeconds: PRESENCE_LEASE_TTL_SECONDS,
		keyTtlSeconds: Math.max(PRESENCE_KEY_TTL_SECONDS, PRESENCE_LEASE_TTL_SECONDS * 2),
		maxSessionsPerAgent: PRESENCE_MAX_SESSIONS_PER_AGENT,
	};
}

function pickVisibleState(sessions: PresenceSessionRecord[]): PresenceState {
	if (sessions.some((session) => session.state === "active")) return "active";
	if (sessions.some((session) => session.state === "idle")) return "idle";
	return "background";
}

function dedupeBoundedAgentIds(agentIds: string[]) {
	return Array.from(new Set(agentIds.filter((agentId) => typeof agentId === "string" && agentId.trim()))).slice(
		0,
		100,
	);
}

function positiveInt(value: string | undefined, fallback: number) {
	if (!value) return fallback;
	const parsed = Number.parseInt(value, 10);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}
