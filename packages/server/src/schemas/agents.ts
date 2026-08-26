import type * as schema from "@server/db/schema";
import { AGENT_CAPABILITY_NAMES } from "@server/features/agents/capabilities";
import { Username } from "@server/features/agents/username";
import { z } from "zod";

export type AgentProfile = typeof schema.agentProfile.$inferSelect;

export const PersistentAgentCreateBody = z.strictObject({
	name: z.string().trim().min(1).max(100),
	username: Username,
	description: z.string().trim().max(1_000).optional(),
	isPublic: z.boolean().optional().default(false),
});

export const PersistentAgentParams = z.strictObject({
	agentId: z.uuid("agentId must be a valid UUID"),
});

const AgentApprovalFields = {
	deviceCode: z.uuid("deviceCode must be a valid UUID"),
	userCode: z.string().trim().min(1).max(64),
	capabilities: z
		.array(z.string().trim().pipe(z.enum(AGENT_CAPABILITY_NAMES)))
		.min(1)
		.max(AGENT_CAPABILITY_NAMES.length)
		.refine((capabilities) => new Set(capabilities).size === capabilities.length, "Capabilities must be unique")
		.optional(),
} satisfies z.ZodRawShape;

export const PersistentAgentBindBody = z.strictObject({
	...AgentApprovalFields,
});

export const EphemeralAgentCreateBody = z.strictObject({
	...AgentApprovalFields,
	username: Username,
	isPublic: z.boolean().optional().default(false),
});

export const AgentLifecycleResponse = z.strictObject({
	id: z.uuid(),
	kind: z.enum(["persistent", "ephemeral"]),
	name: z.string(),
	username: z.string(),
	description: z.string().nullable(),
	image: z.string().nullable(),
	isPublic: z.boolean(),
	userId: z.uuid(),
	organizationId: z.uuid().nullable(),
	agentAuthId: z.uuid().nullable(),
	createdAt: z.iso.datetime({ offset: true }),
	updatedAt: z.iso.datetime({ offset: true }),
});

export type AgentLifecycleResponse = z.infer<typeof AgentLifecycleResponse>;
