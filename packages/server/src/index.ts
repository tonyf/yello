import "dotenv/config";
import * as Sentry from "@sentry/bun";
import api from "@server/api/index";
import { type AuthType, auth } from "@server/features/auth";
import { validateEnv } from "@server/infra/env";
import { logger, serializeError } from "@server/infra/logger";
import { closeRedisClient, getRedisClient } from "@server/infra/redis";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { serveStatic } from "hono/bun";
import { requestId } from "hono/request-id";
import { secureHeaders } from "hono/secure-headers";
import { timeout } from "hono/timeout";

validateEnv();

if (process.env.SENTRY_DSN) {
	Sentry.init({
		dsn: process.env.SENTRY_DSN,
		environment: process.env.NODE_ENV ?? "development",
		tracesSampleRate: 0,
	});
}

const API_BODY_LIMIT_BYTES = 256 * 1024;
const AVATAR_BODY_LIMIT_BYTES = 2 * 1024 * 1024;

function isAvatarUpload(method: string, path: string) {
	return method === "PUT" && (path === "/api/users/me/avatar" || /^\/api\/agents\/[^/]+\/avatar$/.test(path));
}

// The web app talks to its own origin and reads chat streams from S2 directly.
function cspConnectSources() {
	const sources = ["'self'"];
	const basinEndpoint =
		process.env.S2_BASIN_ENDPOINT ?? (process.env.S2_BASIN ? `https://${process.env.S2_BASIN}.b.s2.dev` : null);
	if (basinEndpoint) {
		try {
			sources.push(new URL(basinEndpoint).origin);
		} catch {
			/* ignore malformed endpoint */
		}
	}
	for (const extra of (process.env.CSP_EXTRA_CONNECT_SRC ?? "").split(",")) {
		if (extra.trim()) sources.push(extra.trim());
	}
	return sources;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
	return Promise.race([
		promise,
		new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms)),
	]);
}

const app = new Hono<{ Variables: AuthType }>({
	strict: false,
})
	.use(
		"*",
		secureHeaders({
			contentSecurityPolicy: {
				defaultSrc: ["'self'"],
				scriptSrc: ["'self'"],
				// Radix/shadcn components set inline style attributes.
				styleSrc: ["'self'", "'unsafe-inline'"],
				imgSrc: ["'self'", "blob:", "data:", "https:"],
				fontSrc: ["'self'", "data:"],
				connectSrc: cspConnectSources(),
				frameAncestors: ["'self'"],
			},
		}),
	)
	// Request id + structured request log for API traffic.
	.use("/api/*", requestId({ headerName: "X-Request-Id" }))
	.use("/api/*", async (c, next) => {
		const requestId = c.get("requestId");
		const startedAt = performance.now();
		await next();
		logger.info("request", {
			requestId,
			method: c.req.method,
			path: c.req.path,
			status: c.res.status,
			durationMs: Math.round(performance.now() - startedAt),
		});
	})
	.use("/api/*", async (c, next) => {
		if (c.req.path.startsWith("/api/presence/events")) return next();
		return timeout(30_000)(c, next);
	})
	.use("/api/*", (c, next) =>
		bodyLimit({
			maxSize: isAvatarUpload(c.req.method, c.req.path) ? AVATAR_BODY_LIMIT_BYTES : API_BODY_LIMIT_BYTES,
			onError: (context) => context.json({ error: "Request body too large" }, 413),
		})(c, next),
	)
	// Liveness: process is up.
	.get("/api/health", (c) => c.json({ ok: true }))
	// Readiness: dependencies reachable. Redis is optional (presence/rate limits degrade).
	.get("/api/ready", async (c) => {
		const checks: Record<string, string> = {};
		let ready = true;

		try {
			await withTimeout(dbPool`select 1`, 5_000);
			checks.database = "ok";
		} catch (error) {
			checks.database = "unreachable";
			ready = false;
			logger.error("readiness: database check failed", serializeError(error));
		}

		const redis = getRedisClient();
		if (!redis) {
			checks.redis = "unconfigured";
		} else {
			try {
				await withTimeout(redis.ping(), 2_000);
				checks.redis = "ok";
			} catch (error) {
				checks.redis = "unreachable";
				logger.warn("readiness: redis check failed", serializeError(error));
			}
		}
		return c.json({ ready, checks }, ready ? 200 : 503);
	})
	.get("/.well-known/agent-configuration", async (c) => {
		const api = auth.api as Record<string, (...args: unknown[]) => unknown>;
		const configuration = await api.getAgentConfiguration();
		return c.json(configuration as Record<string, unknown>);
	})
	.route("/api", api)
	// Vite emits content-hashed filenames under /assets; cache them forever.
	.use("/assets/*", async (c, next) => {
		await next();
		if (c.res.ok) {
			c.res.headers.set("Cache-Control", "public, max-age=31536000, immutable");
		}
	})
	.use("*", serveStatic({ root: "../web/dist" }))
	.get("*", async (c, next) => {
		await next();
		c.res.headers.set("Cache-Control", "no-cache");
	})
	.get("*", serveStatic({ path: "../web/dist/index.html" }));

app.onError((error, c) => {
	logger.error("unhandled route error", {
		method: c.req.method,
		path: c.req.path,
		requestId: c.var.requestId,
		...serializeError(error),
	});
	if (process.env.SENTRY_DSN) {
		Sentry.captureException(error, {
			extra: { method: c.req.method, path: c.req.path },
		});
	}
	return c.json({ error: "Internal server error" }, 500);
});

import { dbPool } from "@server/db";
import { configureStreamingRequestTimeout } from "@server/infra/http-server";

// Leave headroom inside Railway's 10s drain window (railway.toml drainingSeconds).
const SHUTDOWN_GRACE_MS = 8_000;

if (import.meta.main) {
	const server = Bun.serve({
		port: Number(process.env.PORT ?? 3000),
		fetch(request, server) {
			configureStreamingRequestTimeout(request, server);
			return app.fetch(request);
		},
	});
	logger.info(`server listening on :${server.port}`);

	let shuttingDown = false;
	const shutdown = async (signal: string) => {
		if (shuttingDown) return;
		shuttingDown = true;
		logger.info(`received ${signal}, draining`);

		const hardStop = setTimeout(() => {
			logger.error("drain window exceeded, exiting");
			process.exit(1);
		}, SHUTDOWN_GRACE_MS);

		// stop(false) stops accepting new connections and waits for in-flight requests.
		await server.stop(false);
		await Promise.allSettled([dbPool.close({ timeout: 1 })]);
		closeRedisClient();
		clearTimeout(hardStop);
		logger.info("shutdown complete");
		process.exit(0);
	};

	process.on("SIGTERM", () => void shutdown("SIGTERM"));
	process.on("SIGINT", () => void shutdown("SIGINT"));
}

export type AppType = typeof app;
export type { ApiType } from "@server/api/index";
export { app };
