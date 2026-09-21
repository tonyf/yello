import { analyticsPerson, analyticsPersonProperties, type AnalyticsPerson } from "@server/infra/analytics-person";
import { logger } from "@server/infra/logger";
import { postHogConfiguration } from "@server/infra/posthog";
import {
	serverUsageActor,
	serverUsageEvent,
	type ServerUsageActor,
	type ServerUsageEvent,
} from "@server/protocol/server-usage";
import { PostHog } from "posthog-node";

let client: PostHog | undefined;

let stopped = false;

function getClient() {
	if (stopped) return;

	if (client) return client;
	const config = postHogConfiguration();

	if (!config) return;
	const { token, host } = config;
	client = new PostHog(token, {
		host,
		disableGeoip: true,
		enableExceptionAutocapture: false,
		maxQueueSize: 1_000,
	});
	client.on("error", () => logger.warn("Server usage analytics transport failed"));

	return client;
}

/** Best-effort product events with stable authenticated user or agent identities. */
export function captureServerUsage(input: ServerUsageEvent, identity: ServerUsageActor): void {
	try {
		const parsed = serverUsageEvent.safeParse(input);
		const actor = serverUsageActor.safeParse(identity);

		if (!parsed.success || !actor.success) {
			logger.warn("Invalid server usage analytics event dropped");

			return;
		}

		const sdk = getClient();

		if (!sdk) return;
		const { event, ...actionProperties } = parsed.data;
		const { userId, agentId } = actor.data;
		const actorType = agentId ? "agent" : "human";

		const properties = {
			...actionProperties,
			source: "server_usage",
			schema_version: 2,
			$process_person_profile: true,
			actor_type: actorType,
			user_id: userId,
			agent_id: agentId,
			$set: { owner_user_id: userId, actor_type: actorType },
		};

		sdk.capture({
			distinctId: agentId ?? userId,
			event,
			timestamp: new Date(),
			disableGeoip: true,
			properties,
		});
	} catch {
		logger.warn("Server usage analytics capture failed");
	}
}

/** Profile changes use identify without changing the stable event identity. */
export function identifyServerUser(input: AnalyticsPerson): void {
	try {
		const person = analyticsPerson.safeParse(input);

		if (!person.success) return;
		getClient()?.identify({
			distinctId: person.data.id,
			properties: analyticsPersonProperties(person.data),
			disableGeoip: true,
		});
	} catch {
		logger.warn("Server analytics identification failed");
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
