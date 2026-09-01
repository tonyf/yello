import { z } from "zod";

const PresenceState = z.enum(["active", "idle", "background"]);

const AgentId = z.uuid();

export const PresenceSessionBody = z.strictObject({
	state: PresenceState.optional(),
});

export const PresenceSessionParams = z.strictObject({
	sessionId: z.uuid(),
});

export const PresenceAgentIdsQuery = z.strictObject({
	agentIds: z
		.string()
		.transform((value) => [
			...new Set(
				value
					.split(",")
					.map((id) => id.trim())
					.filter(Boolean),
			),
		])
		.pipe(
			z
				.array(AgentId, { error: "agentIds must contain valid UUIDs" })
				.min(1, "At least one agentId is required")
				.max(100, "Presence supports at most 100 agents"),
		),
});

export const PresenceLeaseResponse = z.object({
	sessionId: z.uuid(),

	expiresAt: z.iso.datetime({ offset: true }),

	ttlSeconds: z.number().int().min(1),

	heartbeatIntervalSeconds: z.number().int().min(1),
});

export const PresenceSnapshotsResponse = z.object({
	available: z.boolean(),

	asOf: z.iso.datetime({ offset: true }),

	snapshots: z.array(
		z.object({
			agentId: AgentId,

			status: z.enum(["online", "offline", "unknown"]),

			state: PresenceState.nullable(),
		}),
	),
});
