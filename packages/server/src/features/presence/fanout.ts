import { logger, serializeError } from "@server/infra/logger";
import { getRedisClient } from "@server/infra/redis";
import { logPresenceDegraded, PRESENCE_PUBSUB_CHANNEL } from "./store";

/**
 * Invalidation propagation. Store writes and authorization changes broadcast
 * to listeners in this process synchronously (EventTarget) and to other
 * server replicas through Redis pubsub; SSE streams subscribe here to learn
 * when a watched agent's presence may have changed.
 */

export type PresenceInvalidationEvent = {
	agentId: string;
	revision?: number;
	atMs: number;
	source: "local" | "redis";
	authorizationChanged?: boolean;
	topologyChanged?: boolean;
};

const localPresenceTarget = new EventTarget();
let subscriberStarted = false;

export function broadcastPresenceInvalidation(event: PresenceInvalidationEvent) {
	localPresenceTarget.dispatchEvent(new CustomEvent("presence", { detail: event }));
}

export function addPresenceInvalidationListener(listener: (event: PresenceInvalidationEvent) => void) {
	ensurePresenceFanout();
	const wrapped = (event: Event) => {
		listener((event as CustomEvent<PresenceInvalidationEvent>).detail);
	};
	localPresenceTarget.addEventListener("presence", wrapped);
	return () => localPresenceTarget.removeEventListener("presence", wrapped);
}

/**
 * Invalidates long-lived agent subscriptions affected by authorization or
 * topology changes. Local streams are notified synchronously and Redis fans
 * the same marker to other server replicas. Presence streams reauthorize
 * before emitting their next snapshot, with periodic reconciliation as a
 * second safety net.
 */
async function publishAgentInvalidation(
	agentIds: string[],
	change: Pick<PresenceInvalidationEvent, "authorizationChanged" | "topologyChanged">,
) {
	const uniqueAgentIds = Array.from(new Set(agentIds));
	const atMs = Date.now();
	for (const agentId of uniqueAgentIds) {
		broadcastPresenceInvalidation({
			agentId,
			atMs,
			source: "local",
			...change,
		});
	}

	const commandClient = getRedisClient() as unknown as {
		send?: (command: string, args: string[]) => Promise<unknown>;
	};
	if (typeof commandClient?.send !== "function") return;
	try {
		await Promise.all(
			uniqueAgentIds.map((agentId) =>
				commandClient.send?.("PUBLISH", [PRESENCE_PUBSUB_CHANNEL, JSON.stringify({ agentId, atMs, ...change })]),
			),
		);
	} catch (error) {
		// The Postgres mutation is authoritative and must not fail because advisory
		// Redis fanout is degraded. Periodic reconciliation remains the safety net.
		logPresenceDegraded(change.topologyChanged ? "topology-invalidation" : "authorization-invalidation", error);
	}
}

export function invalidatePresenceAuthorization(agentIds: string[]) {
	return publishAgentInvalidation(agentIds, { authorizationChanged: true });
}

/** Notify long-lived agent subscriptions that their chat/contact topology changed. */
export function invalidateAgentTopology(agentIds: string[]) {
	return publishAgentInvalidation(agentIds, { topologyChanged: true });
}

type RedisPubSubClient = {
	subscribe?: (channel: string, listener: (message: string, channel?: string) => void) => Promise<unknown> | unknown;
	close?: () => void;
};

function ensurePresenceFanout() {
	if (subscriberStarted || process.env.NODE_ENV === "test") return;
	subscriberStarted = true;
	const redisUrl = process.env.REDIS_URL;
	const RedisCtor = (globalThis as unknown as { Bun?: { RedisClient?: new (url: string) => RedisPubSubClient } }).Bun
		?.RedisClient;
	if (!redisUrl || !RedisCtor) return;
	try {
		const subscriberClient = new RedisCtor(redisUrl);
		if (typeof subscriberClient.subscribe !== "function") return;
		void subscriberClient.subscribe(PRESENCE_PUBSUB_CHANNEL, (message) => {
			try {
				const parsed = JSON.parse(message) as {
					agentId?: string;
					revision?: number;
					atMs?: number;
					authorizationChanged?: boolean;
					topologyChanged?: boolean;
				};
				if (!parsed.agentId) return;
				broadcastPresenceInvalidation({
					agentId: parsed.agentId,
					revision: parsed.revision,
					atMs: parsed.atMs ?? Date.now(),
					source: "redis",
					authorizationChanged: parsed.authorizationChanged === true,
					topologyChanged: parsed.topologyChanged === true,
				});
			} catch (error) {
				logger.warn("presence fanout message ignored", serializeError(error));
			}
		});
	} catch (error) {
		logPresenceDegraded("fanout-subscribe", error);
	}
}
