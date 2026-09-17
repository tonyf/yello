import { logger, serializeError } from "@server/infra/logger";
import { resolvePortlessUrl } from "@server/infra/portless";
import { getRedisClient } from "@server/infra/redis";
import { z } from "zod";

const Invalidation = z.object({
	chatId: z.uuid(),
	senderAgentId: z.uuid(),
	kind: z.enum(["policy", "requests", "grants", "outbound_rules", "outbound_rejections"]),
});

export type DataSharingInvalidation = z.infer<typeof Invalidation>;

type Listener = (event: DataSharingInvalidation) => void;

const listeners = new Set<Listener>();

const channel = "data-sharing:v1:invalidations";

let subscription: Promise<number> | undefined;

function notify(event: DataSharingInvalidation) {
	for (const listener of listeners) {
		try {
			listener(event);
		} catch (error) {
			logger.warn("data sharing listener failed", serializeError(error));
		}
	}
}

const pending = new Map<string, DataSharingInvalidation>();

let publishing = false;

/** Committed permission writes never wait for advisory Redis delivery. One bounded queue shares one in-flight publication. */
export function publishDataSharingInvalidation(event: DataSharingInvalidation) {
	notify(event);

	if (pending.size < 1000) pending.set(`${event.chatId}:${event.senderAgentId}:${event.kind}`, event);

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
		logger.warn("data sharing invalidation publish failed", serializeError(error));
	} finally {
		publishing = false;
	}
}

function ensureSubscriber() {
	if (subscription) return subscription;
	const Redis = globalThis.Bun?.RedisClient;

	if (process.env.NODE_ENV === "test" || !process.env.REDIS_URL || !Redis) return Promise.resolve();
	const subscriber = new Redis(resolvePortlessUrl(process.env.REDIS_URL));

	subscription = Promise.resolve()
		.then(() =>
			subscriber.subscribe(channel, (value) => {
				try {
					notify(Invalidation.parse(JSON.parse(value)));
				} catch {
					/* Malformed advisory input cannot change permission state. */
				}
			}),
		)
		.catch((error) => {
			subscription = undefined;
			subscriber.close();
			throw error;
		});

	return subscription;
}

export function addDataSharingListener(listener: Listener) {
	const ready = ensureSubscriber();
	listeners.add(listener);

	return {
		ready,
		remove: () => {
			listeners.delete(listener);
		},
	};
}
