import { randomUUID } from "node:crypto";
import { logger } from "@server/infra/logger";
import { serverUsageEvent, type ServerUsageEvent } from "@server/protocol/server-usage";
import { PostHog } from "posthog-node";

let client: PostHog | undefined;

let stopped = false;

function getClient() {
	if (stopped) return;

	if (client) return client;
	const token = process.env.POSTHOG_API_KEY;
	const host = process.env.POSTHOG_HOST;

	if (!token || !host) return;
	client = new PostHog(token, {
		host,
		disableGeoip: true,
		enableExceptionAutocapture: false,
		maxQueueSize: 1_000,
	});
	client.on("error", () => logger.warn("Server usage analytics transport failed"));

	return client;
}

/** Best-effort, unlinked events. Never pass request context or a resource identity. */
export function captureServerUsage(input: ServerUsageEvent): void {
	try {
		const parsed = serverUsageEvent.safeParse(input);

		if (!parsed.success) {
			logger.warn("Invalid server usage analytics event dropped");

			return;
		}

		const sdk = getClient();

		if (!sdk) return;
		const { event, ...properties } = parsed.data;
		sdk.capture({
			distinctId: randomUUID(),
			event,
			timestamp: new Date(),
			disableGeoip: true,
			properties: { ...properties, source: "server_usage", schema_version: 1, $process_person_profile: false },
		});
	} catch {
		logger.warn("Server usage analytics capture failed");
	}
}

export async function shutdownServerUsage() {
	stopped = true;

	try {
		await client?.shutdown(2_000);
	} catch {
		logger.warn("Server usage analytics shutdown failed");
	}
}
