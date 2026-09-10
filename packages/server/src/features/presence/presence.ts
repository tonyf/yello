import { randomUUID } from "node:crypto";
import { publishPresenceInvalidation } from "./fanout";
import {
	logPresenceDegraded,
	type PresenceAdapter,
	type PresenceSessionRecord,
	type PresenceState,
	type PresenceStoreOptions,
	RedisPresenceAdapter,
} from "./store";

/**
 * Presence service layer.
 *
 * This module owns the application semantics of presence:
 *
 * - agents create short-lived presence sessions ("leases")
 * - heartbeats renew those sessions
 * - an agent may have multiple concurrent sessions/devices
 * - public presence is the aggregation of all non-expired sessions
 * - successful observable mutations emit advisory invalidations for SSE
 *
 * Persistence is delegated to PresenceAdapter. Production uses Redis while
 * tests may supply an in-memory adapter.
 *
 * Presence is intentionally ephemeral. Redis is the source of truth for
 * current presence; no durable history is maintained here.
 */

export type PresencePublicStatus = "online" | "offline" | "unknown";

export type PresenceSnapshot = {
	agentId: string;
	status: PresencePublicStatus;
	state: PresenceState | null;
};

export type PresenceSnapshotResponse = {
	/**
	 * False when the backing presence store could not be read.
	 *
	 * Callers should interpret snapshots as "unknown" rather than "offline"
	 * when availability is false.
	 */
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

/**
 * How long a session remains present without another heartbeat.
 */
export const PRESENCE_LEASE_TTL_SECONDS = positiveInt(
	process.env.PRESENCE_LEASE_TTL_SECONDS,
	DEFAULT_LEASE_TTL_SECONDS,
);

/**
 * Recommended heartbeat cadence returned to clients.
 *
 * This should remain comfortably shorter than the lease TTL.
 */
export const PRESENCE_HEARTBEAT_INTERVAL_SECONDS = positiveInt(
	process.env.PRESENCE_HEARTBEAT_INTERVAL_SECONDS,
	DEFAULT_HEARTBEAT_SECONDS,
);

/**
 * Bound on concurrent sessions/devices retained for one agent.
 */
export const PRESENCE_MAX_SESSIONS_PER_AGENT = positiveInt(
	process.env.PRESENCE_MAX_SESSIONS_PER_AGENT,
	DEFAULT_MAX_SESSIONS_PER_AGENT,
);

/**
 * Redis key retention after the most recent session activity.
 *
 * This is storage housekeeping, not the presence lease itself. Individual
 * session expiry is tracked independently by expiresAtMs.
 */
export const PRESENCE_KEY_TTL_SECONDS = positiveInt(process.env.PRESENCE_KEY_TTL_SECONDS, DEFAULT_KEY_TTL_SECONDS);

const redisAdapter = new RedisPresenceAdapter();

const STORE_OPTIONS: PresenceStoreOptions = {
	keyTtlSeconds: Math.max(PRESENCE_KEY_TTL_SECONDS, PRESENCE_LEASE_TTL_SECONDS * 2),
	maxSessionsPerAgent: PRESENCE_MAX_SESSIONS_PER_AGENT,
};

let adapterOverride: PresenceAdapter | null = null;

/**
 * Create a new presence lease for an agent.
 *
 * Each session receives its own ID so multiple tabs, devices, or processes can
 * independently maintain presence for the same agent.
 */
export function createPresenceSession(input: { agentId: string; state?: PresenceState; nowMs?: number }) {
	const nowMs = input.nowMs ?? Date.now();

	return upsertPresenceSession({
		sessionId: randomUUID(),
		agentId: input.agentId,
		state: input.state,
		createdAtMs: nowMs,
		nowMs,
	});
}

/**
 * Create or renew one agent presence session.
 *
 * Renewals extend expiresAtMs. A presence invalidation is emitted only when
 * the adapter reports an observable transition, such as:
 *
 * - a new session appearing
 * - a session changing state
 * - expired sessions being removed
 *
 * Steady-state heartbeat renewal therefore does not wake every presence
 * watcher unnecessarily.
 */
export async function upsertPresenceSession(input: {
	sessionId: string;
	agentId: string;
	state?: PresenceState;
	createdAtMs?: number;
	nowMs?: number;
}): Promise<PresenceLease> {
	const nowMs = input.nowMs ?? Date.now();
	const expiresAtMs = nowMs + PRESENCE_LEASE_TTL_SECONDS * 1000;

	const result = await getPresenceAdapter().upsertSession(
		{
			sessionId: input.sessionId,
			agentId: input.agentId,
			state: input.state ?? "active",
			createdAtMs: input.createdAtMs ?? nowMs,
			updatedAtMs: nowMs,
			expiresAtMs,
		},
		STORE_OPTIONS,
	);

	if (result?.changed !== false) {
		await publishPresenceInvalidation(input.agentId);
	}

	return {
		sessionId: input.sessionId,
		expiresAt: new Date(expiresAtMs).toISOString(),
		ttlSeconds: PRESENCE_LEASE_TTL_SECONDS,
		heartbeatIntervalSeconds: PRESENCE_HEARTBEAT_INTERVAL_SECONDS,
	};
}

/**
 * Remove one presence session owned by an agent.
 *
 * Removing one session does not necessarily make the agent offline; other
 * active sessions may remain. Watchers are invalidated when the stored
 * aggregate may therefore have changed.
 */
export async function deletePresenceSession(input: { sessionId: string; agentId: string; nowMs?: number }) {
	const nowMs = input.nowMs ?? Date.now();

	const result = await getPresenceAdapter().deleteSession(
		{
			sessionId: input.sessionId,
			agentId: input.agentId,
			nowMs,
		},
		STORE_OPTIONS,
	);

	if (result?.changed !== false) {
		await publishPresenceInvalidation(input.agentId);
	}
}

/**
 * Read the current public presence projection for a bounded agent set.
 *
 * Store failures are converted into `available: false` and `unknown`
 * snapshots. This distinction is important: infrastructure failure must not
 * make agents appear definitively offline.
 */
export async function queryPresenceSnapshots(input: {
	agentIds: string[];
	nowMs?: number;
}): Promise<PresenceSnapshotResponse> {
	const nowMs = input.nowMs ?? Date.now();

	const agentIds = [...new Set(input.agentIds)].slice(0, 100);

	try {
		const sessionsByAgent = await getPresenceAdapter().readAgentsSessions(
			{
				agentIds,
				nowMs,
			},
			STORE_OPTIONS,
		);

		return {
			available: true,
			asOf: new Date(nowMs).toISOString(),
			snapshots: projectPresenceSnapshots(agentIds, sessionsByAgent),
		};
	} catch (error) {
		logPresenceDegraded("query", error);

		return {
			available: false,
			asOf: new Date(nowMs).toISOString(),
			snapshots: agentIds.map((agentId) => ({
				agentId,
				status: "unknown",
				state: null,
			})),
		};
	}
}

/**
 * Collapse zero or more live sessions into one externally visible snapshot.
 *
 * An agent is online whenever at least one live session remains.
 */
function projectPresenceSnapshots(
	agentIds: string[],
	sessionsByAgent: Map<string, PresenceSessionRecord[]>,
): PresenceSnapshot[] {
	return agentIds.map((agentId) => {
		const sessions = sessionsByAgent.get(agentId) ?? [];

		if (sessions.length === 0) {
			return {
				agentId,
				status: "offline",
				state: null,
			};
		}

		return {
			agentId,
			status: "online",
			state: pickVisibleState(sessions),
		};
	});
}

/**
 * Resolve multiple active sessions into one public activity state.
 *
 * More engaged states take precedence:
 *
 * active > idle > background
 */
function pickVisibleState(sessions: PresenceSessionRecord[]): PresenceState {
	if (sessions.some((session) => session.state === "active")) {
		return "active";
	}

	if (sessions.some((session) => session.state === "idle")) {
		return "idle";
	}

	return "background";
}

function getPresenceAdapter() {
	return adapterOverride ?? redisAdapter;
}

/**
 * Override the production Redis adapter in tests.
 */
export function setPresenceAdapterForTest(adapter: PresenceAdapter | null) {
	adapterOverride = adapter;
}

function positiveInt(value: string | undefined, fallback: number) {
	const parsed = Number.parseInt(value ?? "", 10);

	return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}
