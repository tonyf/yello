import { and, eq, inArray, or } from "drizzle-orm";
import { db } from "@/db";
import * as schema from "@/db/schema";
import {
	canManageAgent,
	canReadAgent,
	isDissolvedOrganizationMetadata,
	listManagedAgentUserIds,
	listReadableAgentUserIds,
} from "@/lib/agent-ownership";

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

/** Organizations the user belongs to, excluding dissolved wrapper orgs. */
export async function listMemberOrgIds(userId: string) {
	const memberships = await db
		.select({
			organizationId: schema.member.organizationId,
			metadata: schema.organization.metadata,
		})
		.from(schema.member)
		.innerJoin(schema.organization, eq(schema.organization.id, schema.member.organizationId))
		.where(eq(schema.member.userId, userId));

	return Array.from(
		new Set(
			memberships
				.filter((membership) => !isDissolvedOrganizationMetadata(membership.metadata))
				.map((membership) => membership.organizationId),
		),
	);
}

/**
 * Organizations whose visibility grants apply to the viewer: a human's member
 * orgs; an agent inherits its owning org, or its owner user's member orgs.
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

	return ownership.ownerUserId ? listMemberOrgIds(ownership.ownerUserId) : [];
}

async function listViewerAgentUserIds(viewer: AgentViewer) {
	return viewer.role === "agent" ? [viewer.id] : await listManagedAgentUserIds(viewer.id);
}

async function hasContactVisibility(viewer: AgentViewer, agentUserId: string) {
	const viewerAgentUserIds = await listViewerAgentUserIds(viewer);
	if (viewerAgentUserIds.length === 0) {
		return false;
	}

	const [contact] = await db
		.select({ id: schema.agentContact.id })
		.from(schema.agentContact)
		.where(
			or(
				and(
					eq(schema.agentContact.agentUserId, agentUserId),
					inArray(schema.agentContact.contactUserId, viewerAgentUserIds),
				),
				and(
					inArray(schema.agentContact.agentUserId, viewerAgentUserIds),
					eq(schema.agentContact.contactUserId, agentUserId),
				),
			),
		)
		.limit(1);

	return !!contact;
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
	const canManage = viewer.role !== "agent" && (await canManageAgent(viewer.id, agentUserId));
	const canReadThroughOwner = viewer.role !== "agent" && (await canReadAgent(viewer.id, agentUserId));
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
	const [managedIds, readableIds] = isHumanViewer
		? await Promise.all([listManagedAgentUserIds(viewer.id), listReadableAgentUserIds(viewer.id)])
		: [[], []];
	const managedSet = new Set(managedIds);
	const readableSet = new Set(readableIds);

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

	const viewerAgentIds = undecidedIds.length > 0 ? await listViewerAgentUserIds(viewer) : [];
	const contactSet = new Set<string>();
	if (undecidedIds.length > 0 && viewerAgentIds.length > 0) {
		const contacts = await db
			.select({
				agentUserId: schema.agentContact.agentUserId,
				contactUserId: schema.agentContact.contactUserId,
			})
			.from(schema.agentContact)
			.where(
				or(
					and(
						inArray(schema.agentContact.agentUserId, undecidedIds),
						inArray(schema.agentContact.contactUserId, viewerAgentIds),
					),
					and(
						inArray(schema.agentContact.agentUserId, viewerAgentIds),
						inArray(schema.agentContact.contactUserId, undecidedIds),
					),
				),
			);
		const undecidedSet = new Set(undecidedIds);
		for (const contact of contacts) {
			if (undecidedSet.has(contact.agentUserId)) contactSet.add(contact.agentUserId);
			if (undecidedSet.has(contact.contactUserId)) contactSet.add(contact.contactUserId);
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
