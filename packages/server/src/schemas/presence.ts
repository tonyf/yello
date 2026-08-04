import * as v from "valibot";

export const PresenceSessionContext = v.object({
	chatId: v.optional(
		v.nullable(v.pipe(v.string(), v.nonEmpty("chatId cannot be empty"), v.maxLength(128, "chatId is too long"))),
	),
});

export const PresenceState = v.optional(v.picklist(["active", "idle", "background"]), "active");

export const CreatePresenceSessionBody = v.object({
	state: PresenceState,
	context: v.optional(v.nullable(PresenceSessionContext)),
});

export const UpdatePresenceSessionBody = v.object({
	state: PresenceState,
	context: v.optional(v.nullable(PresenceSessionContext)),
});

export const PresenceSessionParams = v.object({
	sessionId: v.pipe(v.string(), v.nonEmpty("sessionId is required"), v.maxLength(128)),
});

export const QueryPresenceBody = v.object({
	agentIds: v.pipe(
		v.array(
			v.pipe(
				v.string(),
				v.nonEmpty("agentIds cannot contain empty ids"),
				v.maxLength(128, "agentIds cannot contain ids longer than 128 characters"),
			),
		),
		v.minLength(1, "At least one agentId is required"),
		v.maxLength(100, "Presence query supports at most 100 agents"),
	),
	chatId: v.optional(v.pipe(v.string(), v.nonEmpty("chatId cannot be empty"), v.maxLength(128, "chatId is too long"))),
});

export const PresenceSessionResponse = v.looseObject({
	sessionId: v.string(),
	agentId: v.string(),
	state: v.string(),
	kind: v.string(),
	expiresAt: v.string(),
	token: v.string(),
});

export const PresenceQueryResponse = v.looseObject({
	available: v.boolean(),
	snapshots: v.array(v.unknown()),
});
