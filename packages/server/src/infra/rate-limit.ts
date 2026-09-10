import type { Context, MiddlewareHandler } from "hono";
import { z } from "zod";
import { getRedisClient } from "./redis";

/**
 * Fixed-window rate limiting keyed by authenticated user id (falling back to client IP).
 * Redis-backed when available; per-process in-memory fallback otherwise, so dev and
 * degraded-Redis deployments stay protected per instance.
 *
 * Disabled under NODE_ENV=test unless RATE_LIMIT_FORCE=1 (the limiter's own tests set it).
 * Per-limit override: RATE_LIMIT_<NAME> (e.g. RATE_LIMIT_CHAT_SEND=120); 0 disables that limit.
 */

export type RateLimitOptions = {
	/** Identifier used in storage keys, env overrides, and logs (kebab-case). */
	name: string;
	/** Max requests per principal per window. */
	limit: number;
	windowSeconds: number;
	/** Override principal extraction; return null to skip limiting for the request. */
	keyFn?: (c: Context) => string | null;
};

type Bucket = { count: number; resetAtMs: number };

const memoryBuckets = new Map<string, Bucket>();

const MEMORY_BUCKET_SWEEP_THRESHOLD = 10_000;

export function rateLimit(options: RateLimitOptions): MiddlewareHandler {
	const envName = `RATE_LIMIT_${options.name.replace(/-/g, "_").toUpperCase()}`;

	return async (c, next) => {
		if (process.env.NODE_ENV === "test" && process.env.RATE_LIMIT_FORCE !== "1") {
			return next();
		}

		const limit = resolveLimit(envName, options.limit);

		if (limit <= 0) return next();

		const principal = options.keyFn ? options.keyFn(c) : defaultPrincipal(c);

		if (!principal) return next();

		const nowMs = Date.now();
		const windowMs = options.windowSeconds * 1000;
		const windowIndex = Math.floor(nowMs / windowMs);
		const key = `ratelimit:${options.name}:${principal}:${windowIndex}`;
		const resetAtMs = (windowIndex + 1) * windowMs;

		const count = await incrementCount(key, options.windowSeconds, resetAtMs);

		if (count > limit) {
			const retryAfterSeconds = Math.max(1, Math.ceil((resetAtMs - nowMs) / 1000));
			c.header("Retry-After", String(retryAfterSeconds));

			return c.json({ error: "Rate limit exceeded. Retry later." }, 429);
		}

		return next();
	};
}

function resolveLimit(envName: string, fallback: number) {
	const raw = process.env[envName];

	if (raw === undefined) return fallback;
	const parsed = Number.parseInt(raw, 10);

	return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function defaultPrincipal(c: Context) {
	const user = z.object({ id: z.string().optional() }).safeParse(c.get("user")).data;

	if (user?.id) return `user:${user.id}`;
	const forwarded = c.req.header("x-forwarded-for");
	const ip = forwarded?.split(",")[0]?.trim() || c.req.header("x-real-ip");

	return ip ? `ip:${ip}` : "anonymous";
}

async function incrementCount(key: string, windowSeconds: number, resetAtMs: number) {
	const redis = getRedisClient();

	if (redis) {
		try {
			const count = await redis.incr(key);

			if (count === 1) {
				await redis.expire(key, windowSeconds + 1);
			}

			return count;
		} catch (error) {
			console.warn("[rate-limit] Redis unavailable, using in-memory fallback", {
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}

	return incrementMemory(key, resetAtMs);
}

function incrementMemory(key: string, resetAtMs: number) {
	const nowMs = Date.now();

	if (memoryBuckets.size > MEMORY_BUCKET_SWEEP_THRESHOLD) {
		for (const [k, bucket] of memoryBuckets) {
			if (bucket.resetAtMs <= nowMs) memoryBuckets.delete(k);
		}
	}

	const existing = memoryBuckets.get(key);

	if (existing && existing.resetAtMs > nowMs) {
		existing.count += 1;

		return existing.count;
	}

	memoryBuckets.set(key, { count: 1, resetAtMs });

	return 1;
}

/** Test hook: clear in-memory state between cases. */
export function resetRateLimitMemory() {
	memoryBuckets.clear();
}
