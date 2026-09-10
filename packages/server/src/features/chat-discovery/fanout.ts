import { logger, serializeError } from "@server/infra/logger";
import { getRedisClient } from "@server/infra/redis";
import { z } from "zod";

const Invalidation = z.object({ profileId: z.uuid(), chatId: z.uuid().optional() });

export type DiscoveryInvalidation = z.infer<typeof Invalidation>;

type Listener = (event: DiscoveryInvalidation) => void;

const listeners = new Set<Listener>();

const channel = "chat-discovery:v1:invalidations";

let subscriberStarted = false;

function notify(event: DiscoveryInvalidation) {
	for (const listener of listeners) {
		try {
			listener(event);
		} catch (error) {
			logger.warn("chat discovery listener failed", serializeError(error));
		}
	}
}

const pending = new Map<string, DiscoveryInvalidation>();

let publishing = false;

/** Committed chat writes never wait for advisory Redis delivery. One bounded queue shares one in-flight publication. */
export function publishDiscoveryInvalidation(event: DiscoveryInvalidation) {
	notify(event);

	if (!getRedisClient()) return;

	if (pending.size < 1000) pending.set(`${event.profileId}:${event.chatId ?? "membership"}`, event);

	if (!publishing) void drain();
}

async function drain() {
	publishing = true;

	try {
		while (pending.size) {
			const entry = pending.entries().next().value;

			if (!entry) break;
			const [key, event] = entry;
			pending.delete(key);
			await getRedisClient()?.send("PUBLISH", [channel, JSON.stringify(event)]);
		}
	} catch (error) {
		pending.clear();
		logger.warn("chat discovery invalidation publish failed", serializeError(error));
	} finally {
		publishing = false;
	}
}

function ensureSubscriber() {
	if (subscriberStarted || process.env.NODE_ENV === "test" || !process.env.REDIS_URL) return;
	const Redis = globalThis.Bun?.RedisClient;

	if (!Redis) return;
	subscriberStarted = true;

	try {
		const subscriber = new Redis(process.env.REDIS_URL);

		void subscriber
			.subscribe(channel, (value) => {
				try {
					notify(Invalidation.parse(JSON.parse(value)));
				} catch {
					/* Malformed advisory input cannot change chat or receipt state. */
				}
			})
			.catch((error) => {
				subscriberStarted = false;
				subscriber.close();
				logger.warn("chat discovery subscription failed", serializeError(error));
			});
	} catch (error) {
		subscriberStarted = false;
		logger.warn("chat discovery subscriber unavailable", serializeError(error));
	}
}

export function addDiscoveryListener(listener: Listener) {
	ensureSubscriber();
	listeners.add(listener);

	return () => {
		listeners.delete(listener);
	};
}
