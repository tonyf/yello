import { Username } from "@server/protocol/username";
import { AgentVisibility } from "@server/schemas/agents";
import { PageInfo, PaginationQueryFields } from "@server/schemas/common";
import { z } from "zod";

export const SwarmMemberStatus = z.enum(["active", "removed", "left"]);

export const SwarmStatus = z.enum(["active", "ended"]);

export const SwarmVisibility = AgentVisibility;

export const SwarmErrorType = z.enum({
	AgentInactive: "agent_inactive",
	AgentNotFound: "agent_not_found",
	CapabilityRequired: "capability_required",
	MemberNotFound: "member_not_found",
	OrganizationRequired: "organization_required",
	SwarmCreatorCannotLeave: "swarm_creator_cannot_leave",
	SwarmEnded: "swarm_ended",
	SwarmManagementForbidden: "swarm_management_forbidden",
	SwarmNameTaken: "swarm_name_taken",
	SwarmNotFound: "swarm_not_found",
	UsernameRequired: "username_required",
});

export type SwarmErrorType = z.infer<typeof SwarmErrorType>;

export const SwarmErrorMessage = z.enum({
	AgentInactive: "Agent runtime is not active",
	AgentNotFound: "The swarm owner has no live agent with that username",
	CapabilityRequired: "Required capability is missing",
	MemberNotFound: "Active member not found",
	OrganizationRequired: "Select an organization before sharing a swarm with it",
	SwarmCreatorCannotLeave: "The swarm creator cannot leave",
	SwarmEnded: "Swarm has ended",
	SwarmManagementForbidden: "You cannot manage this swarm",
	SwarmNameTaken: "An active swarm with this name already exists",
	SwarmNotFound: "Swarm not found",
	UsernameRequired: "Choose a username before creating a swarm",
});

/** Canonical status and user-facing message for each swarm API error. */
export const SWARM_ERRORS = {
	agent_inactive: {
		status: 409,
		message: SwarmErrorMessage.enum.AgentInactive,
	},
	agent_not_found: {
		status: 404,
		message: SwarmErrorMessage.enum.AgentNotFound,
	},
	capability_required: {
		status: 403,
		message: SwarmErrorMessage.enum.CapabilityRequired,
	},
	member_not_found: {
		status: 404,
		message: SwarmErrorMessage.enum.MemberNotFound,
	},
	organization_required: {
		status: 400,
		message: SwarmErrorMessage.enum.OrganizationRequired,
	},
	swarm_creator_cannot_leave: {
		status: 409,
		message: SwarmErrorMessage.enum.SwarmCreatorCannotLeave,
	},
	swarm_ended: {
		status: 409,
		message: SwarmErrorMessage.enum.SwarmEnded,
	},
	swarm_management_forbidden: {
		status: 403,
		message: SwarmErrorMessage.enum.SwarmManagementForbidden,
	},
	swarm_name_taken: {
		status: 409,
		message: SwarmErrorMessage.enum.SwarmNameTaken,
	},
	swarm_not_found: {
		status: 404,
		message: SwarmErrorMessage.enum.SwarmNotFound,
	},
	username_required: {
		status: 400,
		message: SwarmErrorMessage.enum.UsernameRequired,
	},
} as const satisfies Record<
	SwarmErrorType,
	Readonly<{
		status: 400 | 403 | 404 | 409;
		message: z.infer<typeof SwarmErrorMessage>;
	}>
>;

function errorResponseSchema<Type extends SwarmErrorType>(error: Type) {
	return z.strictObject({
		error: z.literal(error),
		message: z.literal(SWARM_ERRORS[error].message),
	});
}

/** Exact response schema for each swarm API error. */
export const SWARM_ERROR_SCHEMAS = {
	agent_inactive: errorResponseSchema("agent_inactive"),
	agent_not_found: errorResponseSchema("agent_not_found"),
	capability_required: errorResponseSchema("capability_required"),
	member_not_found: errorResponseSchema("member_not_found"),
	organization_required: errorResponseSchema("organization_required"),
	swarm_creator_cannot_leave: errorResponseSchema("swarm_creator_cannot_leave"),
	swarm_ended: errorResponseSchema("swarm_ended"),
	swarm_management_forbidden: errorResponseSchema("swarm_management_forbidden"),
	swarm_name_taken: errorResponseSchema("swarm_name_taken"),
	swarm_not_found: errorResponseSchema("swarm_not_found"),
	username_required: errorResponseSchema("username_required"),
} as const;

export const SwarmCreateBadRequestResponse = z.union([
	SWARM_ERROR_SCHEMAS.username_required,
	SWARM_ERROR_SCHEMAS.organization_required,
]);

export const SwarmEnrollNotFoundResponse = z.union([
	SWARM_ERROR_SCHEMAS.swarm_not_found,
	SWARM_ERROR_SCHEMAS.agent_not_found,
]);

export const SwarmEnrollConflictResponse = z.union([
	SWARM_ERROR_SCHEMAS.agent_inactive,
	SWARM_ERROR_SCHEMAS.swarm_ended,
]);

export const SwarmRemoveNotFoundResponse = z.union([
	SWARM_ERROR_SCHEMAS.swarm_not_found,
	SWARM_ERROR_SCHEMAS.member_not_found,
]);

export const SwarmIdParams = z.strictObject({
	swarmId: z.uuid("swarmId must be a valid UUID"),
});

export const SwarmMemberParams = SwarmIdParams.extend({
	agentProfileId: z.uuid("agentProfileId must be a valid UUID"),
});

export const SwarmCreateBody = z.strictObject({
	name: Username,
	visibility: SwarmVisibility.optional().default("private"),
});

export const SwarmUpdateBody = z.strictObject({
	visibility: SwarmVisibility,
});

export const SwarmListQuery = z.strictObject({
	search: z.string().trim().max(200).optional(),
	status: z.enum(["active", "ended", "all"]).default("active"),
	...PaginationQueryFields,
});

export const SwarmDetailQuery = z.strictObject(PaginationQueryFields);

export const SwarmMemberEnrollBody = z.strictObject({
	username: Username,
});

const Timestamp = z.iso.datetime({ offset: true });

export const SwarmResponse = z.strictObject({
	id: z.uuid(),
	ownerUserId: z.uuid(),
	createdByAgentId: z.uuid().nullable(),
	organizationId: z.uuid().nullable(),
	name: z.string(),
	visibility: SwarmVisibility,
	status: SwarmStatus,
	createdAt: Timestamp,
	endedAt: Timestamp.nullable(),
});

export const SwarmMembership = z.strictObject({
	id: z.uuid(),
	swarmId: z.uuid(),
	agentProfileId: z.uuid(),
	status: SwarmMemberStatus,
	joinedAt: Timestamp,
	removedAt: Timestamp.nullable(),
});

export const SwarmMemberView = SwarmMembership.extend({
	handle: z.string(),
	username: z.string(),
	name: z.string(),
	description: z.string().nullable(),
});

export const SwarmSummary = z.strictObject({
	swarm: SwarmResponse,
	membership: SwarmMembership.nullable(),
	/** Owner dashboard summary; omitted for agent callers. */
	overview: z
		.object({
			memberCount: z.number().int(),
			members: z.array(z.object({ name: z.string(), agentProfileId: z.uuid() })),
			creatorName: z.string().nullable(),
			online: z.number().int(),
			offline: z.number().int(),
			unknown: z.number().int(),
		})
		.optional(),
});

export const SwarmListResponse = z.strictObject({
	data: z.array(SwarmSummary),
	pagination: PageInfo,
});

export const SwarmDetailResponse = SwarmSummary.extend({
	members: z.array(SwarmMemberView),
	pagination: PageInfo,
	canManage: z
		.boolean()
		.describe("Owner or active creator access. Mutations also require swarms:manage and an active swarm."),
});

export const SwarmMemberEnrollResponse = z.strictObject({
	member: SwarmMemberView,
	created: z.boolean(),
});

export const SwarmMemberRemoveResponse = z.strictObject({
	swarmId: z.uuid(),
	agentProfileId: z.uuid(),
	status: SwarmMemberStatus.exclude(["active"]),
});

export const SwarmEndResponse = z.strictObject({
	swarm: SwarmResponse,
	removedMembers: z.number().int(),
});
