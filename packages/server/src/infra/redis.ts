import type { RedisClient } from "bun";
import { resolvePortlessUrl } from "./portless";

// Shared lazy Redis client. Callers must tolerate null (Redis unconfigured, or a non-Bun
// runtime such as vitest) and catch operation errors so the service degrades instead of failing.
let client: RedisClient | null | undefined;

export function getRedisClient(): RedisClient | null {
	if (client === undefined) {
		const redisUrl = process.env.REDIS_URL;
		// Resolve the constructor off the Bun global: a static `import from "bun"` breaks
		// under vitest's node runtime, and type-only imports are erased at runtime.
		const RedisCtor = (globalThis as { Bun?: { RedisClient?: new (url: string) => RedisClient } }).Bun?.RedisClient;
		if (!redisUrl || !RedisCtor) {
			if (!redisUrl) console.warn("[redis] REDIS_URL is not set; Redis-backed features are degraded");
			client = null;
		} else {
			client = new RedisCtor(resolvePortlessUrl(redisUrl));
		}
	}
	return client;
}

export function closeRedisClient() {
	if (client) {
		client.close();
	}
	client = undefined;
}
