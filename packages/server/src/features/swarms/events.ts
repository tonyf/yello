import { logger, serializeError } from "@server/infra/logger";
import { resolvePortlessUrl } from "@server/infra/portless";
import { getRedisClient } from "@server/infra/redis";
import { z } from "zod";

const Change = z.object({
	userIds: z.array(z.string()),
	swarmId: z.uuid().optional(),
	kinds: z.array(z.enum(["board", "notifications", "invitations", "swarms"])).max(4),
});

export type SwarmChange = z.infer<typeof Change>;

const listeners = new Map<string, Set<(event: SwarmChange) => void>>();

const channel = "swarms:v1:invalidations";

let subscription: Promise<number> | undefined;

let publishing = 0;

function notify(event: SwarmChange) {
	for (const userId of new Set(event.userIds)) {
		for (const listener of listeners.get(userId) ?? []) listener(event);
	}
}

/** Call only after commit. Native Redis auto-pipelining shares the existing command client. */
export function publishSwarmChange(event: SwarmChange) {
	if (!event.userIds.length || !event.kinds.length) return;
	notify(event);

	// Drop advisory delivery under overload; ready and periodic REST refresh repair missed hints.
	if (publishing >= 1000) return;
	publishing++;
	void Promise.resolve()
		.then(() => getRedisClient()?.publish(channel, JSON.stringify(event)))
		.catch((error) => logger.warn("swarm invalidation publish failed", serializeError(error)))
		.finally(() => {
			publishing--;
		});
}

function ensureSubscriber() {
	if (subscription) return subscription;
	const Redis = globalThis.Bun?.RedisClient;

	if (process.env.NODE_ENV === "test" || !process.env.REDIS_URL || !Redis) return Promise.resolve();
	// A subscribed Redis socket cannot run commands. All viewers share this single subscriber.
	const subscriber = new Redis(resolvePortlessUrl(process.env.REDIS_URL));
	subscription = Promise.resolve()
		.then(() =>
			subscriber.subscribe(channel, (value) => {
				try {
					notify(Change.parse(JSON.parse(value)));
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

/** Bounded, coalesced hints; the wire never includes recipient identities or board content. */
export async function* swarmEvents(userId: string, signal: AbortSignal) {
	if (signal.aborted) return;
	const dirty = new Map<string, Set<SwarmChange["kinds"][number]>>();
	let timer: ReturnType<typeof setTimeout> | undefined;
	let pending: (() => void) | undefined;
	let overflow = false;
	let cancelStartup: (() => void) | undefined;

	const wake = () => {
		clearTimeout(timer);
		pending?.();
		pending = undefined;
	};

	const listener = (event: SwarmChange) => {
		if (overflow) return;
		const first = !dirty.size;
		const key = event.swarmId ?? "";
		const kinds = dirty.get(key) ?? new Set();

		for (const kind of event.kinds) kinds.add(kind);
		dirty.set(key, kinds);

		if (dirty.size > 100) {
			dirty.clear();
			overflow = true;
		}

		if (first && pending) {
			clearTimeout(timer);
			timer = setTimeout(wake, 100);
		}
	};

	const bucket = listeners.get(userId) ?? new Set();
	bucket.add(listener);
	listeners.set(userId, bucket);

	const stop = () => {
		if (!bucket.delete(listener)) return;
		cancelStartup?.();

		if (!bucket.size) listeners.delete(userId);
		wake();
	};

	signal.addEventListener("abort", stop, { once: true });

	try {
		await Promise.race([
			ensureSubscriber(),
			new Promise<void>((resolve) => {
				cancelStartup = resolve;
			}),
		]);
		cancelStartup = undefined;

		if (signal.aborted) return;
		yield { event: "ready", data: "{}" };

		while (!signal.aborted) {
			await new Promise<void>((resolve) => {
				pending = resolve;
				timer = setTimeout(wake, dirty.size || overflow ? 100 : 25_000);
			});

			if (signal.aborted) return;
			const frame = changeFrame(dirty, overflow);
			dirty.clear();
			overflow = false;
			yield frame;
		}
	} finally {
		stop();
		signal.removeEventListener("abort", stop);
	}
}

function changeFrame(dirty: Map<string, Set<SwarmChange["kinds"][number]>>, overflow: boolean) {
	if (overflow) return { event: "ready", data: "{}" };

	if (!dirty.size) return null;
	const changes = [...dirty].map(([swarmId, kinds]) => ({ swarmId: swarmId || undefined, kinds: [...kinds] }));

	return { event: "swarm_changed", data: JSON.stringify({ changes }) };
}
