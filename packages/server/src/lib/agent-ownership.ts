import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import * as schema from "@/db/schema";

export type AgentOwner =
	| {
			type: "user";
			userId: string;
			name: string;
			username: string | null;
			image: string | null;
	  }
	| {
			type: "organization";
			organizationId: string;
			name: string;
			slug: string;
			logo: string | null;
	  };

type UserScope =
	| { type: "personal" }
	| {
			type: "organization";
			id: string;
			slug: string;
			name: string;
			logo: string | null;
			role: string;
			teams: Array<{ id: string; name: string }>;
	  };

const MANAGER_ROLES = new Set(["owner", "admin"]);

function splitRoles(role: string) {
	return role
		.split(",")
		.map((part) => part.trim())
		.filter(Boolean);
}

function hasManagingRole(role: string) {
	return splitRoles(role).some((part) => MANAGER_ROLES.has(part));
}

export function isDissolvedOrganizationMetadata(metadata: string | null | undefined) {
	if (!metadata) {
		return false;
	}

	try {
		const parsed = JSON.parse(metadata) as unknown;
		return (
			!!parsed &&
			typeof parsed === "object" &&
			!Array.isArray(parsed) &&
			(parsed as { dissolved?: unknown }).dissolved === true
		);
	} catch {
		return false;
	}
}

function toUniqueIds(ids: Array<string | null>) {
	return Array.from(new Set(ids.filter((id): id is string => !!id)));
}

/**
 * Resolve the user or organization that owns an agent user.
 */
export async function resolveAgentOwner(agentUserId: string): Promise<AgentOwner | null> {
	const [row] = await db
		.select({
			ownerType: schema.agentOwnership.ownerType,
			userId: schema.user.id,
			userName: schema.user.name,
			userUsername: schema.user.username,
			userImage: schema.user.image,
			organizationId: schema.organization.id,
			organizationName: schema.organization.name,
			organizationSlug: schema.organization.slug,
			organizationLogo: schema.organization.logo,
		})
		.from(schema.agentOwnership)
		.leftJoin(
			schema.user,
			and(eq(schema.agentOwnership.ownerType, "user"), eq(schema.user.id, schema.agentOwnership.ownerUserId)),
		)
		.leftJoin(
			schema.organization,
			and(
				eq(schema.agentOwnership.ownerType, "organization"),
				eq(schema.organization.id, schema.agentOwnership.ownerOrgId),
			),
		)
		.where(eq(schema.agentOwnership.agentUserId, agentUserId))
		.limit(1);

	if (!row) {
		return null;
	}

	if (row.ownerType === "user") {
		if (!row.userId || !row.userName) {
			return null;
		}
		return {
			type: "user",
			userId: row.userId,
			name: row.userName,
			username: row.userUsername,
			image: row.userImage,
		};
	}

	if (!row.organizationId || !row.organizationName || !row.organizationSlug) {
		return null;
	}
	return {
		type: "organization",
		organizationId: row.organizationId,
		name: row.organizationName,
		slug: row.organizationSlug,
		logo: row.organizationLogo,
	};
}

/**
 * Resolve owners for a batch of agent user IDs.
 */
export async function resolveAgentOwnersMap(agentUserIds: string[]): Promise<Record<string, AgentOwner>> {
	const ownerMap: Record<string, AgentOwner> = {};
	const uniqueAgentUserIds = Array.from(new Set(agentUserIds));
	if (uniqueAgentUserIds.length === 0) {
		return ownerMap;
	}

	const ownershipRows = await db
		.select({
			agentUserId: schema.agentOwnership.agentUserId,
			ownerType: schema.agentOwnership.ownerType,
			ownerUserId: schema.agentOwnership.ownerUserId,
			ownerOrgId: schema.agentOwnership.ownerOrgId,
		})
		.from(schema.agentOwnership)
		.where(inArray(schema.agentOwnership.agentUserId, uniqueAgentUserIds));

	const userIds = toUniqueIds(ownershipRows.map((row) => (row.ownerType === "user" ? row.ownerUserId : null)));
	const orgIds = toUniqueIds(ownershipRows.map((row) => (row.ownerType === "organization" ? row.ownerOrgId : null)));

	const userRows =
		userIds.length > 0
			? await db
					.select({
						userId: schema.user.id,
						name: schema.user.name,
						username: schema.user.username,
						image: schema.user.image,
					})
					.from(schema.user)
					.where(inArray(schema.user.id, userIds))
			: [];
	const orgRows =
		orgIds.length > 0
			? await db
					.select({
						organizationId: schema.organization.id,
						name: schema.organization.name,
						slug: schema.organization.slug,
						logo: schema.organization.logo,
					})
					.from(schema.organization)
					.where(inArray(schema.organization.id, orgIds))
			: [];

	const usersById = new Map(
		userRows.map((row) => [
			row.userId,
			{
				type: "user" as const,
				userId: row.userId,
				name: row.name,
				username: row.username,
				image: row.image,
			},
		]),
	);
	const orgsById = new Map(
		orgRows.map((row) => [
			row.organizationId,
			{
				type: "organization" as const,
				organizationId: row.organizationId,
				name: row.name,
				slug: row.slug,
				logo: row.logo,
			},
		]),
	);

	for (const row of ownershipRows) {
		const owner =
			row.ownerType === "user"
				? row.ownerUserId
					? usersById.get(row.ownerUserId)
					: null
				: row.ownerOrgId
					? orgsById.get(row.ownerOrgId)
					: null;
		if (owner) {
			ownerMap[row.agentUserId] = owner;
		}
	}

	return ownerMap;
}

/**
 * Whether a human user can manage an agent.
 */
export async function canManageAgent(callerUserId: string, agentUserId: string): Promise<boolean> {
	const [ownership] = await db
		.select({
			ownerType: schema.agentOwnership.ownerType,
			ownerUserId: schema.agentOwnership.ownerUserId,
			ownerOrgId: schema.agentOwnership.ownerOrgId,
		})
		.from(schema.agentOwnership)
		.where(eq(schema.agentOwnership.agentUserId, agentUserId))
		.limit(1);

	if (!ownership) {
		return false;
	}

	if (ownership.ownerType === "user") {
		return ownership.ownerUserId === callerUserId;
	}

	if (!ownership.ownerOrgId) {
		return false;
	}

	const [membership] = await db
		.select({ role: schema.member.role })
		.from(schema.member)
		.where(and(eq(schema.member.userId, callerUserId), eq(schema.member.organizationId, ownership.ownerOrgId)))
		.limit(1);
	return !!membership && hasManagingRole(membership.role);
}

/**
 * List agent user IDs the caller can manage personally or through managed organizations.
 */
export async function listManagedAgentUserIds(callerUserId: string): Promise<string[]> {
	const personalRows = await db
		.select({ agentUserId: schema.agentOwnership.agentUserId })
		.from(schema.agentOwnership)
		.where(and(eq(schema.agentOwnership.ownerType, "user"), eq(schema.agentOwnership.ownerUserId, callerUserId)));

	const membershipRows = await db
		.select({ organizationId: schema.member.organizationId, role: schema.member.role })
		.from(schema.member)
		.where(eq(schema.member.userId, callerUserId));
	const managedOrgIds = Array.from(
		new Set(membershipRows.filter((row) => hasManagingRole(row.role)).map((row) => row.organizationId)),
	);

	const orgRows =
		managedOrgIds.length > 0
			? await db
					.select({ agentUserId: schema.agentOwnership.agentUserId })
					.from(schema.agentOwnership)
					.where(
						and(
							eq(schema.agentOwnership.ownerType, "organization"),
							inArray(schema.agentOwnership.ownerOrgId, managedOrgIds),
						),
					)
			: [];

	return Array.from(
		new Set([...personalRows.map((row) => row.agentUserId), ...orgRows.map((row) => row.agentUserId)]),
	);
}

/**
 * List personal and organization scopes visible to a human user.
 */
export async function getUserScopes(userId: string): Promise<UserScope[]> {
	const orgRows = await db
		.select({
			id: schema.organization.id,
			slug: schema.organization.slug,
			name: schema.organization.name,
			logo: schema.organization.logo,
			metadata: schema.organization.metadata,
			role: schema.member.role,
		})
		.from(schema.member)
		.innerJoin(schema.organization, eq(schema.organization.id, schema.member.organizationId))
		.where(eq(schema.member.userId, userId));

	const visibleOrgRows = orgRows.filter((row) => !isDissolvedOrganizationMetadata(row.metadata));
	const orgIds = visibleOrgRows.map((row) => row.id);
	const teamRows =
		orgIds.length > 0
			? await db
					.select({
						id: schema.team.id,
						name: schema.team.name,
						organizationId: schema.team.organizationId,
					})
					.from(schema.team)
					.where(inArray(schema.team.organizationId, orgIds))
			: [];
	const teamsByOrg = new Map<string, Array<{ id: string; name: string }>>();
	for (const team of teamRows) {
		const teams = teamsByOrg.get(team.organizationId) ?? [];
		teams.push({ id: team.id, name: team.name });
		teamsByOrg.set(team.organizationId, teams);
	}

	return [
		{ type: "personal" },
		...visibleOrgRows.map((row) => ({
			type: "organization" as const,
			id: row.id,
			slug: row.slug,
			name: row.name,
			logo: row.logo,
			role: row.role,
			teams: teamsByOrg.get(row.id) ?? [],
		})),
	];
}

/**
 * Return the handle segment associated with an agent owner.
 */
export function getOwnerHandle(owner: AgentOwner): string | null {
	return owner.type === "user" ? owner.username : owner.slug;
}
