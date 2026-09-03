import { SwarmRole, Username } from "@server/protocol/username";
import { z } from "zod";
import { Visibility } from "./visibility";

export const SwarmMemberStatus = z.enum(["active", "removed", "left"]);
export const SwarmStatus = z.enum(["active", "ended"]);
export const SwarmVisibility = Visibility;

export const SwarmIdParams = z.strictObject({ swarmId: z.uuid("swarmId must be a valid UUID") });

export const SwarmMemberParams = SwarmIdParams.extend({
	agentProfileId: z.uuid("agentProfileId must be a valid UUID"),
});

/** Swarm names share the username shape so they read well in prompts. */
export const SwarmCreateBody = z.strictObject({
	name: Username.optional(),
	visibility: SwarmVisibility.optional().default("private"),
});

export const SwarmUpdateBody = z.strictObject({
	visibility: SwarmVisibility,
});

export const SwarmListQuery = z.strictObject({
	status: z.enum(["active", "ended", "all"]).default("active"),
});

/** Enroll an agent from the swarm's account, named by username. The role defaults to the username. */
export const SwarmMemberEnrollBody = z.strictObject({
	username: Username,
	role: SwarmRole.optional(),
});

/** Enrollment requested alongside ephemeral profile creation. */
export const SwarmEnrollmentRequest = z.strictObject({
	id: z.uuid("swarm id must be a valid UUID"),
	role: SwarmRole,
});

const Timestamp = z.iso.datetime({ offset: true });

export const SwarmResponse = z.strictObject({
	id: z.uuid(),
	ownerUserId: z.uuid(),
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
	role: z.string(),
	status: SwarmMemberStatus,
	createdBySwarm: z.boolean(),
	joinedAt: Timestamp,
	removedAt: Timestamp.nullable(),
});

/** A membership joined with the profile it names, handle composed server-side. */
export const SwarmMemberView = SwarmMembership.extend({
	handle: z.string(),
	username: z.string(),
	name: z.string(),
	description: z.string().nullable(),
});

export const SwarmSummary = z.strictObject({ swarm: SwarmResponse, membership: SwarmMembership.nullable() });
export const SwarmListResponse = z.strictObject({ swarms: z.array(SwarmSummary) });
export const SwarmDetailResponse = SwarmSummary.extend({
	members: z.array(SwarmMemberView),
	canManage: z.boolean(),
});
export const SwarmMemberEnrollResponse = z.strictObject({ member: SwarmMemberView, created: z.boolean() });
export const SwarmMemberRemoveResponse = z.strictObject({
	swarmId: z.uuid(),
	agentProfileId: z.uuid(),
	status: SwarmMemberStatus,
	runtimeRevoked: z.boolean(),
});
export const SwarmEndResponse = z.strictObject({
	swarm: SwarmResponse,
	removedMembers: z.number().int(),
	revokedRuntimes: z.number().int(),
});
