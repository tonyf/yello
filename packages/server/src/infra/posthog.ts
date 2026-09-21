import type { ProductAnalyticsEvent } from "@server/protocol/analytics";
import { z } from "zod";
import { analyticsPersonProperties, type AnalyticsPerson } from "./analytics-person";

export function postHogConfiguration() {
	const token = process.env.POSTHOG_API_KEY;
	const host = process.env.POSTHOG_HOST;
	const personalKey = process.env.POSTHOG_PERSONAL_API_KEY;
	const projectId = process.env.POSTHOG_PROJECT_ID;
	const apiHost = process.env.POSTHOG_API_HOST;

	// Collection remains off until withdrawal can also be delivered.
	if (!token || !host || !personalKey || !projectId || !apiHost) return undefined;

	return { token, host, personalKey, projectId, apiHost };
}

export async function captureProductEvent(event: ProductAnalyticsEvent, person: AnalyticsPerson) {
	const config = postHogConfiguration();

	if (!config) return false;

	const timestamp = new Date().toISOString();

	const response = await fetch(new URL("/batch/", config.host), {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			api_key: config.token,
			batch: [
				{
					distinct_id: person.id,
					event: "$identify",
					timestamp,
					properties: { $set: analyticsPersonProperties(person), $geoip_disable: true },
				},
				{
					distinct_id: person.id,
					event: "$pageview",
					timestamp,
					properties: { page: event.page, user_id: person.id, actor_type: "human", $geoip_disable: true },
				},
			],
		}),
		signal: AbortSignal.timeout(5_000),
	});

	if (!response.ok) throw new Error(`PostHog capture failed (${response.status})`);

	return true;
}

const deletionResult = z.object({
	persons_found: z.number().int().nonnegative(),
	persons_deleted: z.number().int().nonnegative(),
	persons_queued_for_deletion: z.number().int().nonnegative(),
	events_queued_for_deletion: z.boolean(),
	recordings_queued_for_deletion: z.boolean(),
	deletion_errors: z.array(z.unknown()).length(0),
});

export async function deleteProductAnalytics(distinctId: string, signal?: AbortSignal) {
	const config = postHogConfiguration();

	if (!config) throw new Error("PostHog deletion is not configured");

	const response = await fetch(
		new URL(`/api/projects/${encodeURIComponent(config.projectId)}/persons/bulk_delete/`, config.apiHost),
		{
			method: "POST",
			headers: { Authorization: `Bearer ${config.personalKey}`, "Content-Type": "application/json" },
			body: JSON.stringify({ distinct_ids: [distinctId], delete_events: true, delete_recordings: true }),
			signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(5_000)]) : AbortSignal.timeout(5_000),
		},
	);

	if (!response.ok) throw new Error(`PostHog deletion failed (${response.status})`);
	// A 202 means accepted for asynchronous deletion, not completed erasure.
	const result = deletionResult.parse(await response.json());

	// Capture ingestion creates person rows asynchronously. No match is not
	// evidence that event deletion was accepted, nor a permanent API failure.
	if (result.persons_found === 0) return "no_match" as const;

	if (
		!result.events_queued_for_deletion ||
		!result.recordings_queued_for_deletion ||
		result.persons_deleted + result.persons_queued_for_deletion < result.persons_found
	)
		throw new Error("PostHog did not accept complete analytics deletion");

	return "accepted" as const;
}
