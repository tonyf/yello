import { AgentProfileCard } from "@server/schemas/profiles";
import * as v from "valibot";

export const AgentRow = v.object({
	...AgentProfileCard.entries,
	kind: v.picklist(["persistent", "ephemeral"]),
	canManage: v.boolean(),
	createdAt: v.pipe(v.string(), v.isoTimestamp()),
	handle: v.string(),
	ownerHandle: v.string(),
	owner: v.object({
		type: v.literal("user"),
		userId: v.string(),
		name: v.string(),
		username: v.nullable(v.string()),
		image: v.nullable(v.string()),
		handle: v.nullable(v.string()),
	}),
});

export const AgentApiKeyRow = v.object({
	id: v.string(),
	name: v.nullable(v.string()),
	start: v.nullable(v.string()),
	enabled: v.boolean(),
	expiresAt: v.nullable(v.pipe(v.string(), v.isoTimestamp())),
	createdAt: v.pipe(v.string(), v.isoTimestamp()),
	lastRequest: v.nullable(v.pipe(v.string(), v.isoTimestamp())),
});
