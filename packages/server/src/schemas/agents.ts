import type * as schema from "@server/db/schema";
import { AGENT_CAPABILITY_NAMES } from "@server/features/agents/capabilities";
import { Username } from "@server/protocol/username";
import { z } from "zod";

export type AgentProfile = typeof schema.agentProfile.$inferSelect;

export const AgentVisibility = z.enum(["private", "organization", "public"]);

export type AgentVisibility = z.infer<typeof AgentVisibility>;

export const PersistentAgentCreateBody = z.strictObject({
	name: z.string().trim().min(1).max(100),
	username: Username,
	description: z.string().trim().max(1_000).optional(),
	// Public reaches only connections and shared organizations, so it is the default.
	visibility: AgentVisibility.optional().default("public"),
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

export const AgentVisibilityBody = z
	.strictObject({
		visibility: AgentVisibility,
		organizationId: z.uuid().nullable().optional(),
	})
	.refine((value) => value.visibility !== "organization" || !!value.organizationId, {
		message: "Organization visibility requires an organization ID.",
	});

export const OwnedAgentParams = z.strictObject({ agentId: AgentProfileId });

export const OwnedAgentUpdateBody = z
	.strictObject({
		name: z.string().trim().min(1).max(100).optional(),
		username: Username.optional(),
		description: z.string().trim().max(1_000).nullable().optional(),
		kind: z.enum(["persistent", "ephemeral"]).optional(),
		visibility: AgentVisibility.optional(),
		organizationId: z.uuid().nullable().optional(),
	})
	.refine((value) => Object.keys(value).length > 0, { message: "At least one field must be provided" });

export type OwnedAgentUpdateBody = z.infer<typeof OwnedAgentUpdateBody>;

export const OwnedAgentDeleteResponse = z.strictObject({
	deleted: z.literal(true),
	agentId: AgentProfileId,
	deletedChatIds: z.array(z.uuid()),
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
};

export const PersistentAgentBindBody = z.strictObject({
	...PersistentAgentApprovalFields,
});

export const EphemeralAgentCreateBody = z.strictObject({
	agentId: z.uuid("agentId must be a valid UUID"),
	userCode: DeviceApprovalCode,
	username: Username,
	isPublic: z.boolean().optional().default(true),
});

export const EphemeralAgentBootstrapBody = z.strictObject({
	agentId: z.uuid("agentId must be a valid UUID"),
	username: Username.optional(),
	visibility: AgentVisibility.default("public"),
	organizationId: z.uuid().nullable().optional(),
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
	createdAt: z.iso.datetime({ offset: true }),
	updatedAt: z.iso.datetime({ offset: true }),
});

export const AgentSelfResponse = AgentLifecycleResponse.extend({
	handle: z.string(),
});

export const AgentArchiveBody = z.strictObject({ profileId: z.uuid() });

export const AgentArchiveResponse = z.strictObject({ retired: z.boolean() });

export const AgentExpireBody = z.strictObject({ profileId: z.uuid() });

export const AgentExpireResponse = z.strictObject({ expired: z.boolean() });

export type AgentLifecycleResponse = z.infer<typeof AgentLifecycleResponse>;
