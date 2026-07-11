import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import * as schema from "@/db/schema";
import { isOrgAdmin } from "@/lib/authorization";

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
			canManage: boolean;
			teams: Array<{ id: string; name: string }>;
	  };

export type AgentOwnershipRow = {
	agentUserId: string;
	ownerType: "user" | "organization";
	ownerUserId: string | null;
	ownerOrgId: string | null;
};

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
			userBanned: schema.user.banned,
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
		if (!row.userId || !row.userName || row.userBanned === true) {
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
 * Legacy "Owned by {name} ({email})" card shape rendered on friend requests.
 * Kept separate from {@link AgentOwner} so owner emails never ride along in
 * the responses that serialize the owner object itself.
 */
export type AgentOwnerCard = { name: string; email: string; image: string | null };

export type AgentOwnerDirectory = {
	owners: Record<string, AgentOwner>;
	cards: Record<string, AgentOwnerCard>;
};

/**
 * Resolve owners (and their owner cards) for a batch of agent user IDs in one
 * pass. Banned owner users are omitted.
 */
export async function resolveAgentOwnerDirectory(agentUserIds: string[]): Promise<AgentOwnerDirectory> {
	const directory: AgentOwnerDirectory = { owners: {}, cards: {} };
	const uniqueAgentUserIds = Array.from(new Set(agentUserIds));
	if (uniqueAgentUserIds.length === 0) {
		return directory;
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
						email: schema.user.email,
						image: schema.user.image,
						banned: schema.user.banned,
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
		userRows
			.filter((row) => row.banned !== true)
			.map((row) => [
				row.userId,
				{
					owner: {
						type: "user" as const,
						userId: row.userId,
						name: row.name,
						username: row.username,
						image: row.image,
					},
					card: { name: row.name, email: row.email, image: row.image },
				},
			]),
	);
	const orgsById = new Map(
		orgRows.map((row) => [
			row.organizationId,
			{
				owner: {
					type: "organization" as const,
					organizationId: row.organizationId,
					name: row.name,
					slug: row.slug,
					logo: row.logo,
				},
				card: { name: row.name, email: "", image: row.logo },
			},
		]),
	);

	for (const row of ownershipRows) {
		const entry =
			row.ownerType === "user"
				? row.ownerUserId
					? usersById.get(row.ownerUserId)
					: null
				: row.ownerOrgId
					? orgsById.get(row.ownerOrgId)
					: null;
		if (entry) {
			directory.owners[row.agentUserId] = entry.owner;
			directory.cards[row.agentUserId] = entry.card;
		}
	}

	return directory;
}

/**
 * Resolve owners for a batch of agent user IDs.
 */
export async function resolveAgentOwnersMap(agentUserIds: string[]): Promise<Record<string, AgentOwner>> {
	return (await resolveAgentOwnerDirectory(agentUserIds)).owners;
}

/**
 * Whether a human user can manage an agent.
 */
export async function canManageAgent(callerUserId: string, agentUserId: string): Promise<boolean> {
	return (await getAgentOwnerAccessForTargets(callerUserId, [agentUserId])).manageable.has(agentUserId);
}

/**
 * Resolve the user or organization represented by a preloaded ownership row.
 * Banned owner users are treated as having no resolvable owner.
 */
export async function resolveAgentOwnerFromRow(
	ownership: Pick<AgentOwnershipRow, "ownerType" | "ownerUserId" | "ownerOrgId"> | null,
): Promise<AgentOwner | null> {
	if (!ownership) {
		return null;
	}

	if (ownership.ownerType === "user") {
		if (!ownership.ownerUserId) {
			return null;
		}
		const [user] = await db
			.select({
				userId: schema.user.id,
				name: schema.user.name,
				username: schema.user.username,
				image: schema.user.image,
				banned: schema.user.banned,
			})
			.from(schema.user)
			.where(eq(schema.user.id, ownership.ownerUserId))
			.limit(1);

		if (!user?.name || user.banned === true) {
			return null;
		}
		return {
			type: "user",
			userId: user.userId,
			name: user.name,
			username: user.username,
			image: user.image,
		};
	}

	if (!ownership.ownerOrgId) {
		return null;
	}
	const [organization] = await db
		.select({
			organizationId: schema.organization.id,
			name: schema.organization.name,
			slug: schema.organization.slug,
			logo: schema.organization.logo,
		})
		.from(schema.organization)
		.where(eq(schema.organization.id, ownership.ownerOrgId))
		.limit(1);

	if (!organization?.name || !organization.slug) {
		return null;
	}
	return {
		type: "organization",
		organizationId: organization.organizationId,
		name: organization.name,
		slug: organization.slug,
		logo: organization.logo,
	};
}

/** Whether one agent may discover another before initiating first contact. */
export async function canAgentDiscoverAgent(sourceAgentUserId: string, targetAgentUserId: string): Promise<boolean> {
	const [target] = await db
		.select({ isPublic: schema.user.isPublic, banned: schema.user.banned })
		.from(schema.user)
		.where(and(eq(schema.user.id, targetAgentUserId), eq(schema.user.role, "agent")))
		.limit(1);
	if (!target || target.banned === true || !(await resolveAgentOwner(targetAgentUserId))) return false;

	const ownershipRows = await db
		.select({
			agentUserId: schema.agentOwnership.agentUserId,
			ownerType: schema.agentOwnership.ownerType,
			ownerUserId: schema.agentOwnership.ownerUserId,
			ownerOrgId: schema.agentOwnership.ownerOrgId,
		})
		.from(schema.agentOwnership)
		.where(inArray(schema.agentOwnership.agentUserId, [sourceAgentUserId, targetAgentUserId]));
	const sourceOwner = ownershipRows.find((row) => row.agentUserId === sourceAgentUserId);
	const targetOwner = ownershipRows.find((row) => row.agentUserId === targetAgentUserId);
	if (!sourceOwner || !targetOwner) return false;

	const sameOwner =
		sourceOwner.ownerType === targetOwner.ownerType &&
		(sourceOwner.ownerType === "user"
			? sourceOwner.ownerUserId === targetOwner.ownerUserId
			: sourceOwner.ownerOrgId === targetOwner.ownerOrgId);
	if (sameOwner || target.isPublic === true) return true;

	const audienceOrgIds =
		sourceOwner.ownerType === "organization" && sourceOwner.ownerOrgId ? [sourceOwner.ownerOrgId] : [];
	if (audienceOrgIds.length === 0) return false;

	const [grant] = await db
		.select({ id: schema.agentVisibilityGrant.id })
		.from(schema.agentVisibilityGrant)
		.where(
			and(
				eq(schema.agentVisibilityGrant.agentUserId, targetAgentUserId),
				inArray(schema.agentVisibilityGrant.audienceOrgId, audienceOrgIds),
			),
		)
		.limit(1);
	return !!grant;
}

/**
 * Resolve owner-scope read and management access for a bounded set of agents.
 * Unlike the list helpers below, this never enumerates every agent reachable by
 * the caller, which keeps profile-grid checks proportional to the requested IDs.
 */
export async function getAgentOwnerAccessForTargets(
	callerUserId: string,
	agentUserIds: string[],
	preloadedOwnershipRows: AgentOwnershipRow[] = [],
) {
	const targetIds = Array.from(new Set(agentUserIds));
	const manageable = new Set<string>();
	const readable = new Set<string>();
	if (targetIds.length === 0) {
		return { manageable, readable };
	}

	const preloadedByAgentId = new Map(preloadedOwnershipRows.map((row) => [row.agentUserId, row]));
	const idsToLoad = targetIds.filter((agentUserId) => !preloadedByAgentId.has(agentUserId));
	const loadedRows =
		idsToLoad.length > 0
			? await db
					.select({
						agentUserId: schema.agentOwnership.agentUserId,
						ownerType: schema.agentOwnership.ownerType,
						ownerUserId: schema.agentOwnership.ownerUserId,
						ownerOrgId: schema.agentOwnership.ownerOrgId,
					})
					.from(schema.agentOwnership)
					.where(inArray(schema.agentOwnership.agentUserId, idsToLoad))
			: [];
	const ownershipRows = targetIds.flatMap((agentUserId) => {
		const preloaded = preloadedByAgentId.get(agentUserId);
		if (preloaded) return [preloaded];
		return loadedRows.filter((row) => row.agentUserId === agentUserId);
	});

	const ownerOrgIds = toUniqueIds(ownershipRows.map((row) => row.ownerOrgId));
	const membershipRows =
		ownerOrgIds.length > 0
			? await db
					.select({ organizationId: schema.member.organizationId, role: schema.member.role })
					.from(schema.member)
					.where(and(eq(schema.member.userId, callerUserId), inArray(schema.member.organizationId, ownerOrgIds)))
			: [];
	const membershipByOrgId = new Map(membershipRows.map((row) => [row.organizationId, row.role]));

	for (const ownership of ownershipRows) {
		if (ownership.ownerType === "user") {
			if (ownership.ownerUserId === callerUserId) {
				manageable.add(ownership.agentUserId);
				readable.add(ownership.agentUserId);
			}
			continue;
		}

		const role = ownership.ownerOrgId ? membershipByOrgId.get(ownership.ownerOrgId) : undefined;
		if (!role) continue;
		readable.add(ownership.agentUserId);
		if (isOrgAdmin(role)) manageable.add(ownership.agentUserId);
	}

	return { manageable, readable };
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
		new Set(membershipRows.filter((row) => isOrgAdmin(row.role)).map((row) => row.organizationId)),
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

/** List agent user IDs readable through personal ownership or org membership. */
export async function listReadableAgentUserIds(callerUserId: string): Promise<string[]> {
	const personalRows = await db
		.select({ agentUserId: schema.agentOwnership.agentUserId })
		.from(schema.agentOwnership)
		.where(and(eq(schema.agentOwnership.ownerType, "user"), eq(schema.agentOwnership.ownerUserId, callerUserId)));

	const memberships = await db
		.select({ organizationId: schema.member.organizationId })
		.from(schema.member)
		.where(eq(schema.member.userId, callerUserId));
	const organizationIds = Array.from(new Set(memberships.map((row) => row.organizationId)));
	const organizationRows =
		organizationIds.length > 0
			? await db
					.select({ agentUserId: schema.agentOwnership.agentUserId })
					.from(schema.agentOwnership)
					.where(
						and(
							eq(schema.agentOwnership.ownerType, "organization"),
							inArray(schema.agentOwnership.ownerOrgId, organizationIds),
						),
					)
			: [];

	return Array.from(
		new Set([...personalRows.map((row) => row.agentUserId), ...organizationRows.map((row) => row.agentUserId)]),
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
			role: schema.member.role,
		})
		.from(schema.member)
		.innerJoin(schema.organization, eq(schema.organization.id, schema.member.organizationId))
		.where(eq(schema.member.userId, userId));

	const orgIds = orgRows.map((row) => row.id);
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
		...orgRows.map((row) => ({
			type: "organization" as const,
			id: row.id,
			slug: row.slug,
			name: row.name,
			logo: row.logo,
			role: row.role,
			canManage: isOrgAdmin(row.role),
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
