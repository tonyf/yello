import type * as schema from "@server/db/schema";
import { AGENT_CAPABILITY_NAMES } from "@server/features/agents/capabilities";
import { Username } from "@server/protocol/username";
import { z } from "zod";
import { SwarmEnrollmentRequest, SwarmMemberKind, SwarmMembership, SwarmStatus } from "./swarms";

export type AgentProfile = typeof schema.agentProfile.$inferSelect;
export const AgentVisibility = z.enum(["private", "organization", "public"]);
export type AgentVisibility = z.infer<typeof AgentVisibility>;

export const PersistentAgentCreateBody = z.strictObject({
	name: z.string().trim().min(1).max(100),
	username: Username,
	description: z.string().trim().max(1_000).optional(),
	visibility: AgentVisibility.optional().default("private"),
});

export const AgentProfileId = z.uuid();

export const AgentSelfUpdateBody = z
	.strictObject({
		name: z.string().trim().min(1).max(100).optional(),
		description: z.string().trim().max(1_000).nullable().optional(),
	})
	.refine((value) => value.name !== undefined || value.description !== undefined, {
		message: "At least one of name or description must be provided",
	});

export const PersistentAgentParams = z.strictObject({
	agentId: z.union([AgentProfileId, Username]),
});

const DeviceApprovalCode = z.string().trim().min(1).max(64);

const PersistentAgentApprovalFields = {
	deviceCode: z.uuid("deviceCode must be a valid UUID"),
	userCode: DeviceApprovalCode,
	capabilities: z
		.array(z.string().trim().pipe(z.enum(AGENT_CAPABILITY_NAMES)))
		.min(1)
		.max(AGENT_CAPABILITY_NAMES.length)
		.refine((capabilities) => new Set(capabilities).size === capabilities.length, "Capabilities must be unique")
		.optional(),
} satisfies z.ZodRawShape;

export const PersistentAgentBindBody = z.strictObject({
	...PersistentAgentApprovalFields,
});

const AgentDisplayName = z.string().trim().min(1).max(100);

/** Ephemeral usernames are generated from the display name; a supplied username is kept for the approval page transition. */
export const EphemeralAgentCreateBody = z.strictObject({
	agentId: z.uuid("agentId must be a valid UUID"),
	userCode: DeviceApprovalCode,
	username: Username.optional(),
	isPublic: z.boolean().optional().default(false),
});

export const EphemeralAgentBootstrapBody = z.strictObject({
	agentId: z.uuid("agentId must be a valid UUID"),
	name: AgentDisplayName.optional(),
	swarm: SwarmEnrollmentRequest.optional(),
});

export const EphemeralAgentDenyBody = z.strictObject({
	agentId: z.uuid("agentId must be a valid UUID"),
	userCode: DeviceApprovalCode,
});

export const EphemeralAgentDenyResponse = z.strictObject({
	agentId: z.uuid(),
	status: z.literal("denied"),
});

export const PendingAgentApprovalParams = z.strictObject({
	agentId: z.uuid("agentId must be a valid UUID"),
});

export const PendingAgentApprovalQuery = z.strictObject({
	code: DeviceApprovalCode,
});

export const PendingAgentApprovalResponse = z.strictObject({
	agentId: z.uuid(),
	name: z.string(),
	status: z.string(),
	mode: z.string(),
	capabilities: z.array(z.string()),
	bindingMessage: z.string().nullable(),
	expiresAt: z.iso.datetime({ offset: true }),
});

export const AgentLifecycleResponse = z.strictObject({
	id: z.uuid(),
	kind: z.enum(["persistent", "ephemeral"]),
	name: z.string(),
	username: z.string(),
	description: z.string().nullable(),
	image: z.string().nullable(),
	visibility: AgentVisibility,
	userId: z.uuid(),
	organizationId: z.uuid().nullable(),
	agentAuthId: z.uuid().nullable(),
	retiredAt: z.iso.datetime({ offset: true }).nullable(),
	createdAt: z.iso.datetime({ offset: true }),
	updatedAt: z.iso.datetime({ offset: true }),
});

export type AgentLifecycleResponse = z.infer<typeof AgentLifecycleResponse>;

export const EphemeralAgentBootstrapResponse = AgentLifecycleResponse.extend({
	membership: SwarmMembership.nullable(),
});

export const AgentSwarmMembershipSummary = z.strictObject({
	id: z.uuid(),
	name: z.string(),
	status: SwarmStatus,
	role: z.string(),
	kind: SwarmMemberKind,
});

/** The authenticated runtime's profile plus the context the CLI needs to act by handle. */
export const AgentSelfResponse = AgentLifecycleResponse.extend({
	owner: z.strictObject({ username: z.string() }),
	handle: z.string(),
	swarms: z.array(AgentSwarmMembershipSummary),
});

export type AgentSelfResponse = z.infer<typeof AgentSelfResponse>;
