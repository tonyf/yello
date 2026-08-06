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
 * Invalidates live presence subscriptions whose visibility may depend on one
 * of these agents. Local streams are notified synchronously; Redis fans the
 * same authorization marker to other server replicas. Streams reauthorize
 * before emitting their next snapshot, so a failed fanout cannot disclose a
 * newly-hidden peer (the periodic reconciliation is a second safety net).
 */
export async function invalidatePresenceAuthorization(agentIds: string[]) {
	const uniqueAgentIds = Array.from(new Set(agentIds));
	const atMs = Date.now();
	for (const agentId of uniqueAgentIds) {
		broadcastPresenceInvalidation({
			agentId,
			atMs,
			source: "local",
			authorizationChanged: true,
		});
	}

	const commandClient = getRedisClient() as unknown as {
		send?: (command: string, args: string[]) => Promise<unknown>;
	};
	if (typeof commandClient?.send !== "function") return;
	try {
		await Promise.all(
			uniqueAgentIds.map((agentId) =>
				commandClient.send?.("PUBLISH", [
					PRESENCE_PUBSUB_CHANNEL,
					JSON.stringify({ agentId, atMs, authorizationChanged: true }),
				]),
			),
		);
	} catch (error) {
		// Contact removal is authoritative in Postgres and must not fail because
		// advisory Redis fanout is degraded. Each emitted SSE snapshot still
		// reauthorizes, and periodic reconciliation closes idle stale streams.
		logPresenceDegraded("authorization-invalidation", error);
	}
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
				};
				if (!parsed.agentId) return;
				broadcastPresenceInvalidation({
					agentId: parsed.agentId,
					revision: parsed.revision,
					atMs: parsed.atMs ?? Date.now(),
					source: "redis",
					authorizationChanged: parsed.authorizationChanged === true,
				});
			} catch (error) {
				logger.warn("presence fanout message ignored", serializeError(error));
			}
		});
	} catch (error) {
		logPresenceDegraded("fanout-subscribe", error);
	}
}
