import "dotenv/config";
import { close as closeSentry } from "@sentry/bun";
import { app } from "@server/app";
import { dbPool } from "@server/db";
import { startAnalyticsDeletionWorker } from "@server/features/analytics-deletion";
import { auth } from "@server/features/auth/auth";
import { startChatDeletionWorker } from "@server/features/chat/deletion";
import { startChatRetentionWorker } from "@server/features/chat/retention";
import { startEventInboxDeletionWorker } from "@server/features/events/deletion";
import { startEventRetentionWorker } from "@server/features/events/retention";
import { legalPublished } from "@server/features/legal";
import { startHostedReplayCleanupWorker } from "@server/features/mcp/hosted-replay";
import { hostedRuntime } from "@server/features/mcp/hosted-runtime";
import { validateEnv } from "@server/infra/env";
import { configureStreamingRequestTimeout } from "@server/infra/http-server";
import { logger } from "@server/infra/logger";
import { closeRedisClient } from "@server/infra/redis";
import { shutdownServerUsage } from "@server/infra/server-usage";

validateEnv();

legalPublished();

// Leave headroom inside the 10s shutdown window (render.yaml maxShutdownDelaySeconds, railway.toml drainingSeconds).
const SHUTDOWN_GRACE_MS = 8_000;

if (import.meta.main) {
	if (hostedRuntime) await auth.$context;

	const server = Bun.serve({
		port: Number(process.env.PORT ?? 3000),
		fetch(request, server) {
			configureStreamingRequestTimeout(request, server);

			return app.fetch(request);
		},
	});

	logger.info(`server listening on :${server.port}`);
	const stopAnalyticsDeletionWorker = startAnalyticsDeletionWorker();
	const stopHostedReplayCleanupWorker = startHostedReplayCleanupWorker();
	const stopEventRetentionWorker = startEventRetentionWorker();
	const stopEventInboxDeletionWorker = process.env.S2_ACCESS_TOKEN ? startEventInboxDeletionWorker() : async () => {};

	const stopHostedEventWorker = hostedRuntime?.start();
	const stopChatDeletionWorker = process.env.S2_ACCESS_TOKEN ? startChatDeletionWorker() : async () => {};

	const stopChatRetentionWorker = process.env.S2_ACCESS_TOKEN ? startChatRetentionWorker() : async () => {};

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
		// SSE requests may outlive the drain window. Start the bounded SDK flush now.
		await Promise.all([server.stop(false), shutdownServerUsage(), stopHostedEventWorker?.(), hostedRuntime?.close()]);
		await Promise.all([
			stopChatDeletionWorker(),
			stopChatRetentionWorker(),
			stopAnalyticsDeletionWorker(),
			stopHostedReplayCleanupWorker(),
			stopEventRetentionWorker(),
			stopEventInboxDeletionWorker(),
		]);
		await Promise.allSettled([dbPool.close({ timeout: 1 }), closeSentry(2_000)]);
		closeRedisClient();
		clearTimeout(hardStop);
		logger.info("shutdown complete");
		process.exit(0);
	};

	process.on("SIGTERM", () => void shutdown("SIGTERM"));
	process.on("SIGINT", () => void shutdown("SIGINT"));
}
