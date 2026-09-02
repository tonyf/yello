import { Username } from "@server/protocol/username";
import { z } from "zod";

/** Swarm names share the username shape so they read well in handles and prompts. */
export const SwarmName = Username;

/** Role labels are short, lowercase, and unique among a swarm's active members. */
export const SwarmRole = z
	.string()
	.trim()
	.toLowerCase()
	.min(1)
	.max(32)
	.regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/, "Use lowercase letters, numbers, or hyphens");

export const SwarmMemberKind = z.enum(["orchestrator", "worker"]);
export const SwarmMemberStatus = z.enum(["active", "removed", "left"]);
export const SwarmStatus = z.enum(["active", "ended"]);

export const SwarmIdParams = z.strictObject({
	swarmId: z.uuid("swarmId must be a valid UUID"),
});

export const SwarmMemberParams = z.strictObject({
	swarmId: z.uuid("swarmId must be a valid UUID"),
	agentProfileId: z.uuid("agentProfileId must be a valid UUID"),
});

export const SwarmCreateBody = z.strictObject({
	name: SwarmName.optional(),
});

export const SwarmListQuery = z.strictObject({
	status: z.enum(["active", "ended", "all"]).optional().default("active"),
});

export const SwarmMemberEnrollBody = z.strictObject({
	agentProfileId: z.uuid("agentProfileId must be a valid UUID"),
	role: SwarmRole,
	kind: SwarmMemberKind.optional().default("worker"),
});

/** Enrollment requested alongside ephemeral profile creation. */
export const SwarmEnrollmentRequest = z.strictObject({
	id: z.uuid("swarm id must be a valid UUID"),
	role: SwarmRole,
});

export const SwarmResponse = z.strictObject({
	id: z.uuid(),
	ownerUserId: z.uuid(),
	name: z.string(),
	status: SwarmStatus,
	createdBy: z.uuid().nullable(),
	createdAt: z.iso.datetime({ offset: true }),
	updatedAt: z.iso.datetime({ offset: true }),
	endedAt: z.iso.datetime({ offset: true }).nullable(),
});

/** The caller's own membership in a swarm. */
export const SwarmMembership = z.strictObject({
	swarmId: z.uuid(),
	agentProfileId: z.uuid(),
	role: z.string(),
	kind: SwarmMemberKind,
	status: SwarmMemberStatus,
	createdBySwarm: z.boolean(),
	joinedAt: z.iso.datetime({ offset: true }),
});

export const SwarmMemberView = z.strictObject({
	agentProfileId: z.uuid(),
	handle: z.string(),
	username: z.string(),
	name: z.string(),
	description: z.string().nullable(),
	role: z.string(),
	kind: SwarmMemberKind,
	status: SwarmMemberStatus,
	createdBySwarm: z.boolean(),
	joinedAt: z.iso.datetime({ offset: true }),
	retiredAt: z.iso.datetime({ offset: true }).nullable(),
});

/** A swarm as seen by one caller, with that caller's membership when it has one. */
export const SwarmSummary = z.strictObject({
	swarm: SwarmResponse,
	membership: SwarmMembership.nullable(),
});

export const SwarmListResponse = z.strictObject({
	swarms: z.array(SwarmSummary),
});

export const SwarmDetailResponse = z.strictObject({
	swarm: SwarmResponse,
	membership: SwarmMembership.nullable(),
	members: z.array(SwarmMemberView),
});

export const SwarmMembersResponse = z.strictObject({
	swarm: SwarmResponse,
	members: z.array(SwarmMemberView),
});

export const SwarmMemberEnrollResponse = z.strictObject({
	member: SwarmMemberView,
	created: z.boolean(),
});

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

export type SwarmMemberKind = z.infer<typeof SwarmMemberKind>;
export type SwarmMemberStatus = z.infer<typeof SwarmMemberStatus>;
export type SwarmMemberView = z.infer<typeof SwarmMemberView>;
export type SwarmMembership = z.infer<typeof SwarmMembership>;
