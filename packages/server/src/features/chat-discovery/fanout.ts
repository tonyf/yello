import { logger, serializeError } from "@server/infra/logger";
import { resolvePortlessUrl } from "@server/infra/portless";
import { getRedisClient } from "@server/infra/redis";
import { z } from "zod";

const Invalidation = z.object({ profileId: z.uuid(), chatId: z.uuid().optional() });

export type DiscoveryInvalidation = z.infer<typeof Invalidation>;

type Listener = (event: DiscoveryInvalidation) => void;

const listeners = new Set<Listener>();

const channel = "chat-discovery:v1:invalidations";

let subscription: Promise<number> | undefined;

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
	require("node:fs").appendFileSync("/tmp/yello-e2e-trace.log", `${Date.now()} SRV-publish ${process.pid} ` + JSON.stringify(event) + "\n");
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
	if (subscription) return subscription;
	const Redis = globalThis.Bun?.RedisClient;

	if (process.env.NODE_ENV === "test" || !process.env.REDIS_URL || !Redis) return Promise.resolve();
	const subscriber = new Redis(resolvePortlessUrl(process.env.REDIS_URL));
	subscription = Promise.resolve()
		.then(() =>
			subscriber.subscribe(channel, (value) => {
				require("node:fs").appendFileSync("/tmp/yello-e2e-trace.log", `${Date.now()} SRV-recv ${process.pid} ` + value + "\n");
				try {
					notify(Invalidation.parse(JSON.parse(value)));
				} catch {
					/* Advisory input only. */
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

export function addDiscoveryListener(listener: Listener) {
	const ready = ensureSubscriber();
	listeners.add(listener);

	return {
		ready,
		remove: () => {
			listeners.delete(listener);
		},
	};
}
