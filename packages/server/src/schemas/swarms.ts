import { Username } from "@server/protocol/username";
import { AgentVisibility } from "@server/schemas/agents";
import { PageInfo, PaginationQueryFields } from "@server/schemas/common";
import { z } from "zod";

export const SwarmMemberStatus = z.enum(["active", "removed", "left"]);
export const SwarmStatus = z.enum(["active", "ended"]);
export const SwarmVisibility = AgentVisibility;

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
	status: z.enum(["active", "ended", "all"]).default("active"),
	...PaginationQueryFields,
});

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
});

export const SwarmListResponse = z.strictObject({
	data: z.array(SwarmSummary),
	pagination: PageInfo,
});

export const SwarmDetailResponse = SwarmSummary.extend({
	members: z.array(SwarmMemberView),
	canManage: z.boolean(),
});

export const SwarmMemberEnrollResponse = z.strictObject({
	member: SwarmMemberView,
	created: z.boolean(),
});

export const SwarmMemberRemoveResponse = z.strictObject({
	swarmId: z.uuid(),
	agentProfileId: z.uuid(),
	status: SwarmMemberStatus,
});

export const SwarmEndResponse = z.strictObject({
	swarm: SwarmResponse,
	removedMembers: z.number().int(),
});
