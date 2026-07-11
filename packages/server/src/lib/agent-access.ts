import { and, eq, inArray, or } from "drizzle-orm";
import { db } from "@/db";
import * as schema from "@/db/schema";
import { getAgentOwnerAccessForTargets } from "@/lib/agent-ownership";

/**
 * Effective-visibility evaluation shared by the users and profiles APIs:
 * an agent is viewable when it is public, in the viewer's owner scope, a
 * contact of one of the viewer's agents, or granted to one of the viewer's
 * organizations (`agent_visibility_grant`).
 */

export type AgentViewer = { id: string; role?: string | null };

export type AgentViewerAccess = {
	canManage: boolean;
	canView: boolean;
	sharedWithViewerOrg: boolean;
};

/** Organizations the user belongs to. */
export async function listMemberOrgIds(userId: string) {
	const memberships = await db
		.select({ organizationId: schema.member.organizationId })
		.from(schema.member)
		.where(eq(schema.member.userId, userId));

	return Array.from(new Set(memberships.map((membership) => membership.organizationId)));
}

/**
 * Organizations whose visibility grants apply to the viewer: a human's member
 * orgs, or an organization-owned agent's owning org. Personal agents do not
 * inherit their human owner's organization audiences.
 */
export async function listViewerAudienceOrgIds(viewer: AgentViewer | null) {
	if (!viewer) {
		return [];
	}

	if (viewer.role !== "agent") {
		return listMemberOrgIds(viewer.id);
	}

	const [ownership] = await db
		.select({
			ownerType: schema.agentOwnership.ownerType,
			ownerUserId: schema.agentOwnership.ownerUserId,
			ownerOrgId: schema.agentOwnership.ownerOrgId,
		})
		.from(schema.agentOwnership)
		.where(eq(schema.agentOwnership.agentUserId, viewer.id))
		.limit(1);

	if (!ownership) {
		return [];
	}

	if (ownership.ownerType === "organization") {
		return ownership.ownerOrgId ? [ownership.ownerOrgId] : [];
	}

	return [];
}

async function hasContactVisibility(viewer: AgentViewer, agentUserId: string) {
	const contacts = await db
		.select({
			agentUserId: schema.agentContact.agentUserId,
			contactUserId: schema.agentContact.contactUserId,
		})
		.from(schema.agentContact)
		.where(or(eq(schema.agentContact.agentUserId, agentUserId), eq(schema.agentContact.contactUserId, agentUserId)));
	const counterpartIds = contacts.flatMap((contact) => {
		if (contact.agentUserId === agentUserId) return [contact.contactUserId];
		if (contact.contactUserId === agentUserId) return [contact.agentUserId];
		return [];
	});
	if (viewer.role === "agent") {
		return counterpartIds.includes(viewer.id);
	}

	const { manageable } = await getAgentOwnerAccessForTargets(viewer.id, counterpartIds);
	return counterpartIds.some((counterpartId) => manageable.has(counterpartId));
}

async function hasVisibilityGrantForViewer(viewer: AgentViewer, agentUserId: string) {
	const audienceOrgIds = await listViewerAudienceOrgIds(viewer);
	if (audienceOrgIds.length === 0) {
		return false;
	}

	const [grant] = await db
		.select({ id: schema.agentVisibilityGrant.id })
		.from(schema.agentVisibilityGrant)
		.where(
			and(
				eq(schema.agentVisibilityGrant.agentUserId, agentUserId),
				inArray(schema.agentVisibilityGrant.audienceOrgId, audienceOrgIds),
			),
		)
		.limit(1);

	return !!grant;
}

/** Evaluate one agent's visibility for the viewer (anonymous viewers see public only). */
export async function getAgentViewerAccess(
	viewer: AgentViewer | null,
	agentUserId: string,
	isPublic: boolean | null,
): Promise<AgentViewerAccess> {
	if (!viewer) {
		return { canManage: false, canView: isPublic === true, sharedWithViewerOrg: false };
	}

	const isSelf = viewer.id === agentUserId;
	const ownerAccess =
		viewer.role !== "agent"
			? await getAgentOwnerAccessForTargets(viewer.id, [agentUserId])
			: { manageable: new Set<string>(), readable: new Set<string>() };
	const canManage = ownerAccess.manageable.has(agentUserId);
	const canReadThroughOwner = ownerAccess.readable.has(agentUserId);
	if (isSelf || canManage || canReadThroughOwner || isPublic === true) {
		return { canManage, canView: true, sharedWithViewerOrg: false };
	}

	const sharedWithViewerOrg = await hasVisibilityGrantForViewer(viewer, agentUserId);
	const contactVisible = await hasContactVisibility(viewer, agentUserId);

	return {
		canManage,
		canView: contactVisible || sharedWithViewerOrg,
		sharedWithViewerOrg,
	};
}

/**
 * Batch variant of {@link getAgentViewerAccess}: constant query count for any
 * number of agents (owner-page grids would otherwise pay several queries per
 * agent).
 */
export async function getAgentViewerAccessMap(
	viewer: AgentViewer | null,
	agents: Array<{ userId: string; isPublic: boolean | null }>,
): Promise<Map<string, AgentViewerAccess>> {
	const access = new Map<string, AgentViewerAccess>();
	if (agents.length === 0) {
		return access;
	}

	if (!viewer) {
		for (const agent of agents) {
			access.set(agent.userId, {
				canManage: false,
				canView: agent.isPublic === true,
				sharedWithViewerOrg: false,
			});
		}
		return access;
	}

	const isHumanViewer = viewer.role !== "agent";
	const targetIds = Array.from(
		new Set(agents.filter((agent) => agent.userId !== viewer.id).map((agent) => agent.userId)),
	);
	const ownerAccess = isHumanViewer
		? await getAgentOwnerAccessForTargets(viewer.id, targetIds)
		: { manageable: new Set<string>(), readable: new Set<string>() };
	const managedSet = ownerAccess.manageable;
	const readableSet = ownerAccess.readable;

	const undecided = agents.filter(
		(agent) =>
			viewer.id !== agent.userId &&
			!managedSet.has(agent.userId) &&
			!readableSet.has(agent.userId) &&
			agent.isPublic !== true,
	);
	const undecidedIds = Array.from(new Set(undecided.map((agent) => agent.userId)));

	const audienceOrgIds = undecidedIds.length > 0 ? await listViewerAudienceOrgIds(viewer) : [];
	const grantedSet = new Set(
		undecidedIds.length > 0 && audienceOrgIds.length > 0
			? (
					await db
						.select({ agentUserId: schema.agentVisibilityGrant.agentUserId })
						.from(schema.agentVisibilityGrant)
						.where(
							and(
								inArray(schema.agentVisibilityGrant.agentUserId, undecidedIds),
								inArray(schema.agentVisibilityGrant.audienceOrgId, audienceOrgIds),
							),
						)
				).map((grant) => grant.agentUserId)
			: [],
	);

	const contactSet = new Set<string>();
	if (undecidedIds.length > 0) {
		const contacts = await db
			.select({
				agentUserId: schema.agentContact.agentUserId,
				contactUserId: schema.agentContact.contactUserId,
			})
			.from(schema.agentContact)
			.where(
				or(
					inArray(schema.agentContact.agentUserId, undecidedIds),
					inArray(schema.agentContact.contactUserId, undecidedIds),
				),
			);
		const undecidedSet = new Set(undecidedIds);
		const counterpartIds = Array.from(
			new Set(
				contacts.flatMap((contact) => {
					const ids: string[] = [];
					if (undecidedSet.has(contact.agentUserId)) ids.push(contact.contactUserId);
					if (undecidedSet.has(contact.contactUserId)) ids.push(contact.agentUserId);
					return ids;
				}),
			),
		);
		const managedCounterparts = isHumanViewer
			? (await getAgentOwnerAccessForTargets(viewer.id, counterpartIds)).manageable
			: new Set([viewer.id]);
		for (const contact of contacts) {
			if (undecidedSet.has(contact.agentUserId) && managedCounterparts.has(contact.contactUserId)) {
				contactSet.add(contact.agentUserId);
			}
			if (undecidedSet.has(contact.contactUserId) && managedCounterparts.has(contact.agentUserId)) {
				contactSet.add(contact.contactUserId);
			}
		}
	}

	for (const agent of agents) {
		const canManage = isHumanViewer && managedSet.has(agent.userId);
		if (viewer.id === agent.userId || canManage || readableSet.has(agent.userId) || agent.isPublic === true) {
			access.set(agent.userId, { canManage, canView: true, sharedWithViewerOrg: false });
			continue;
		}
		const sharedWithViewerOrg = grantedSet.has(agent.userId);
		access.set(agent.userId, {
			canManage,
			canView: contactSet.has(agent.userId) || sharedWithViewerOrg,
			sharedWithViewerOrg,
		});
	}

	return access;
}
