import * as v from "valibot";

export const PresenceSessionBody = v.object({
	state: v.optional(v.picklist(["active", "idle", "background"])),
});

export const PresenceSessionParams = v.object({
	sessionId: v.pipe(v.string(), v.nonEmpty("sessionId is required"), v.maxLength(128)),
});

export const PresenceAgentIdsQuery = v.object({
	agentIds: v.pipe(
		v.string(),
		v.transform((value) =>
			Array.from(
				new Set(
					value
						.split(",")
						.map((id) => id.trim())
						.filter(Boolean),
				),
			),
		),
		v.check((ids) => ids.length > 0, "At least one agentId is required"),
		v.check((ids) => ids.length <= 100, "Presence supports at most 100 agents"),
		v.check((ids) => ids.every((id) => id.length <= 128), "agentIds cannot contain ids longer than 128 characters"),
	),
});

export const PresenceLeaseResponse = v.object({
	sessionId: v.string(),
	expiresAt: v.string(),
	ttlSeconds: v.number(),
	heartbeatIntervalSeconds: v.number(),
});

export const PresenceSnapshotsResponse = v.object({
	available: v.boolean(),
	asOf: v.string(),
	snapshots: v.array(
		v.object({
			agentId: v.string(),
			status: v.picklist(["online", "offline", "unknown"]),
			state: v.nullable(v.picklist(["active", "idle", "background"])),
		}),
	),
});
