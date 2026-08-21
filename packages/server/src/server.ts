import "dotenv/config";
import * as Sentry from "@sentry/bun";
import { app } from "@server/app";
import { dbPool } from "@server/db";
import { validateEnv } from "@server/infra/env";
import { configureStreamingRequestTimeout } from "@server/infra/http-server";
import { logger } from "@server/infra/logger";
import { closeRedisClient } from "@server/infra/redis";

validateEnv();

if (process.env.SENTRY_DSN) {
	Sentry.init({
		dsn: process.env.SENTRY_DSN,
		environment: process.env.NODE_ENV ?? "development",
		tracesSampleRate: 0,
	});
}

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
