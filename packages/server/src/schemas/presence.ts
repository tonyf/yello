import * as v from "valibot";

const PresenceState = v.picklist(["active", "idle", "background"]);

const AgentId = v.pipe(v.string(), v.uuid());

export const PresenceSessionBody = v.strictObject({
	state: v.optional(PresenceState),
});

export const PresenceSessionParams = v.strictObject({
	sessionId: v.pipe(v.string(), v.uuid()),
});

export const PresenceAgentIdsQuery = v.strictObject({
	agentIds: v.pipe(
		v.string(),

		v.transform((value) => [
			...new Set(
				value
					.split(",")
					.map((id) => id.trim())
					.filter(Boolean),
			),
		]),

		v.check((ids) => ids.length > 0, "At least one agentId is required"),

		v.check((ids) => ids.length <= 100, "Presence supports at most 100 agents"),

		v.check((ids) => ids.every((id) => v.is(AgentId, id)), "agentIds must contain valid UUIDs"),
	),
});

export const PresenceLeaseResponse = v.object({
	sessionId: v.pipe(v.string(), v.uuid()),

	expiresAt: v.pipe(v.string(), v.isoTimestamp()),

	ttlSeconds: v.pipe(v.number(), v.integer(), v.minValue(1)),

	heartbeatIntervalSeconds: v.pipe(v.number(), v.integer(), v.minValue(1)),
});

export const PresenceSnapshotsResponse = v.object({
	available: v.boolean(),

	asOf: v.pipe(v.string(), v.isoTimestamp()),

	snapshots: v.array(
		v.object({
			agentId: AgentId,

			status: v.picklist(["online", "offline", "unknown"]),

			state: v.nullable(PresenceState),
		}),
	),
});
