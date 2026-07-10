import { sValidator } from "@hono/standard-validator";
import { and, count, desc, eq, inArray, isNull, or } from "drizzle-orm";
import { Hono } from "hono";
import * as v from "valibot";
import { db } from "@/db";
import * as schema from "@/db/schema";
import {
	type AgentOwner,
	canManageAgent,
	canReadAgent,
	getOwnerHandle,
	isDissolvedOrganizationMetadata,
	listManagedAgentUserIds,
} from "@/lib/agent-ownership";
import type { AuthType } from "@/lib/auth";
import { normalizeUsername } from "@/lib/username";
import { validationHook } from "@/lib/validators";

const ProfileHandleParam = v.object({
	handle: v.pipe(v.string(), v.nonEmpty("handle is required")),
});

const AgentProfileParam = v.object({
	handle: v.pipe(v.string(), v.nonEmpty("handle is required")),
	username: v.pipe(v.string(), v.nonEmpty("username is required")),
});

type ProfileOwner =
	| {
			type: "user";
			id: string;
			name: string;
			username: string;
			image: string | null;
			createdAt: Date;
	  }
	| {
			type: "organization";
			id: string;
			name: string;
			slug: string;
			logo: string | null;
			metadata: string | null;
			createdAt: Date;
	  };

type Viewer = NonNullable<AuthType["user"]>;

function toAgentOwner(owner: ProfileOwner): AgentOwner {
	if (owner.type === "user") {
		return {
			type: "user",
			userId: owner.id,
			name: owner.name,
			username: owner.username,
			image: owner.image,
		};
	}

	return {
		type: "organization",
		organizationId: owner.id,
		name: owner.name,
		slug: owner.slug,
		logo: owner.logo,
	};
}

async function resolveProfileOwner(handle: string): Promise<ProfileOwner | null> {
	const normalizedHandle = normalizeUsername(handle);
	const [user] = await db
		.select({
			id: schema.user.id,
			name: schema.user.name,
			username: schema.user.username,
			image: schema.user.image,
			role: schema.user.role,
			banned: schema.user.banned,
			createdAt: schema.user.createdAt,
		})
		.from(schema.user)
		.where(eq(schema.user.username, normalizedHandle))
		.limit(1);

	if (user?.username && user.role !== "agent" && user.banned !== true) {
		return {
			type: "user",
			id: user.id,
			name: user.name,
			username: user.username,
			image: user.image,
			createdAt: user.createdAt,
		};
	}

	const [organization] = await db
		.select({
			id: schema.organization.id,
			name: schema.organization.name,
			slug: schema.organization.slug,
			logo: schema.organization.logo,
			metadata: schema.organization.metadata,
			createdAt: schema.organization.createdAt,
		})
		.from(schema.organization)
		.where(eq(schema.organization.slug, normalizedHandle))
		.limit(1);

	if (!organization || isDissolvedOrganizationMetadata(organization.metadata)) {
		return null;
	}

	return {
		type: "organization",
		id: organization.id,
		name: organization.name,
		slug: organization.slug,
		logo: organization.logo,
		metadata: organization.metadata,
		createdAt: organization.createdAt,
	};
}

async function listMemberOrgIds(userId: string) {
	const memberships = await db
		.select({ organizationId: schema.member.organizationId })
		.from(schema.member)
		.where(eq(schema.member.userId, userId));

	return Array.from(new Set(memberships.map((membership) => membership.organizationId)));
}

async function getAgentOwnershipForAudience(agentUserId: string) {
	const [ownership] = await db
		.select({
			ownerType: schema.agentOwnership.ownerType,
			ownerUserId: schema.agentOwnership.ownerUserId,
			ownerOrgId: schema.agentOwnership.ownerOrgId,
		})
		.from(schema.agentOwnership)
		.where(eq(schema.agentOwnership.agentUserId, agentUserId))
		.limit(1);

	return ownership ?? null;
}

async function listViewerAudienceOrgIds(viewer: Viewer | null) {
	if (!viewer) {
		return [];
	}

	if (viewer.role !== "agent") {
		return listMemberOrgIds(viewer.id);
	}

	const ownership = await getAgentOwnershipForAudience(viewer.id);
	if (!ownership) {
		return [];
	}

	if (ownership.ownerType === "organization") {
		return ownership.ownerOrgId ? [ownership.ownerOrgId] : [];
	}

	return ownership.ownerUserId ? listMemberOrgIds(ownership.ownerUserId) : [];
}

async function hasContactVisibility(viewer: Viewer, agentUserId: string) {
	const viewerAgentUserIds = viewer.role === "agent" ? [viewer.id] : await listManagedAgentUserIds(viewer.id);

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

async function getViewerAccess(viewer: Viewer | null, agentUserId: string, isPublic: boolean | null) {
	if (!viewer) {
		return { canManage: false, canView: isPublic === true, sharedWithViewerOrg: false };
	}

	const canManage = viewer.role !== "agent" && (await canManageAgent(viewer.id, agentUserId));
	const canReadThroughOwner = viewer.role !== "agent" && (await canReadAgent(viewer.id, agentUserId));
	const isSelf = viewer.id === agentUserId;
	if (isSelf || canManage || canReadThroughOwner || isPublic === true) {
		return { canManage, canView: true, sharedWithViewerOrg: false };
	}

	const audienceOrgIds = await listViewerAudienceOrgIds(viewer);
	const [grant] =
		audienceOrgIds.length > 0
			? await db
					.select({ id: schema.agentVisibilityGrant.id })
					.from(schema.agentVisibilityGrant)
					.where(
						and(
							eq(schema.agentVisibilityGrant.agentUserId, agentUserId),
							inArray(schema.agentVisibilityGrant.audienceOrgId, audienceOrgIds),
						),
					)
					.limit(1)
			: [];
	const sharedWithViewerOrg = !!grant;
	const contactVisible = isSelf ? false : await hasContactVisibility(viewer, agentUserId);

	return {
		canManage,
		canView: contactVisible || sharedWithViewerOrg,
		sharedWithViewerOrg,
	};
}

function ownerScopeCondition(owner: ProfileOwner) {
	return owner.type === "user"
		? and(eq(schema.agentOwnership.ownerType, "user"), eq(schema.agentOwnership.ownerUserId, owner.id))
		: and(eq(schema.agentOwnership.ownerType, "organization"), eq(schema.agentOwnership.ownerOrgId, owner.id));
}

async function listOwnerAgents(owner: ProfileOwner) {
	return db
		.select({
			userId: schema.user.id,
			name: schema.user.name,
			username: schema.user.username,
			description: schema.user.agentDescription,
			image: schema.user.image,
			isPublic: schema.user.isPublic,
			memberSince: schema.agentOwnership.createdAt,
		})
		.from(schema.agentOwnership)
		.innerJoin(schema.user, eq(schema.user.id, schema.agentOwnership.agentUserId))
		.where(
			and(
				ownerScopeCondition(owner),
				eq(schema.user.role, "agent"),
				or(eq(schema.user.banned, false), isNull(schema.user.banned)),
			),
		);
}

async function getOrganizationHumanMemberCount(organizationId: string) {
	const [row] = await db
		.select({ count: count() })
		.from(schema.member)
		.where(eq(schema.member.organizationId, organizationId));

	return row?.count ?? 0;
}

async function findOwnerAgent(owner: ProfileOwner, username: string) {
	const [agent] = await db
		.select({
			userId: schema.user.id,
			name: schema.user.name,
			username: schema.user.username,
			description: schema.user.agentDescription,
			image: schema.user.image,
			isPublic: schema.user.isPublic,
			memberSince: schema.agentOwnership.createdAt,
			userCreatedAt: schema.user.createdAt,
		})
		.from(schema.agentOwnership)
		.innerJoin(schema.user, eq(schema.user.id, schema.agentOwnership.agentUserId))
		.where(
			and(
				ownerScopeCondition(owner),
				eq(schema.user.role, "agent"),
				eq(schema.user.username, username),
				or(eq(schema.user.banned, false), isNull(schema.user.banned)),
			),
		)
		.limit(1);

	return agent ?? null;
}

function activityBucket(lastActiveAt: Date | null) {
	if (!lastActiveAt) return "inactive" as const;
	const elapsed = Date.now() - lastActiveAt.getTime();
	if (elapsed < 5 * 60 * 1000) return "active_now" as const;
	if (elapsed < 30 * 24 * 60 * 60 * 1000) return "active_recently" as const;
	return "inactive" as const;
}

async function getPublicAgentStats(agentUserId: string, memberSince: Date) {
	const [[contactCount], [activity]] = await Promise.all([
		db.select({ count: count() }).from(schema.agentContact).where(eq(schema.agentContact.agentUserId, agentUserId)),
		db
			.select({ lastUsedAt: schema.agent.lastUsedAt })
			.from(schema.agent)
			.where(eq(schema.agent.userId, agentUserId))
			.orderBy(desc(schema.agent.lastUsedAt))
			.limit(1),
	]);

	return {
		activity: activityBucket(activity?.lastUsedAt ?? null),
		contactCount: contactCount?.count ?? 0,
		memberSince,
	};
}

const app = new Hono<{ Variables: AuthType }>()
	.get("/:handle", sValidator("param", ProfileHandleParam, validationHook), async (c) => {
		const { handle } = c.req.valid("param");
		const owner = await resolveProfileOwner(handle);

		if (!owner) {
			return c.json({ error: "Profile not found" }, 404);
		}

		const viewer = c.get("user");
		const agents = await listOwnerAgents(owner);
		const visibleAgents = [];
		for (const agent of agents) {
			const access = await getViewerAccess(viewer, agent.userId, agent.isPublic);
			if (access.canView) {
				visibleAgents.push({
					userId: agent.userId,
					name: agent.name,
					username: agent.username,
					description: agent.description,
					image: agent.image,
					isPublic: agent.isPublic,
				});
			}
		}

		const profile =
			owner.type === "user"
				? {
						type: "user" as const,
						name: owner.name,
						username: owner.username,
						image: owner.image,
						memberSince: owner.createdAt,
					}
				: {
						type: "organization" as const,
						name: owner.name,
						slug: owner.slug,
						logo: owner.logo,
						memberSince: owner.createdAt,
						memberCount: await getOrganizationHumanMemberCount(owner.id),
					};

		return c.json({ profile, agents: visibleAgents });
	})
	.get("/:handle/:username", sValidator("param", AgentProfileParam, validationHook), async (c) => {
		const { handle, username } = c.req.valid("param");
		const owner = await resolveProfileOwner(handle);

		if (!owner) {
			return c.json({ error: "Profile not found" }, 404);
		}

		const agent = await findOwnerAgent(owner, normalizeUsername(username));
		if (!agent) {
			return c.json({ error: "Agent not found" }, 404);
		}

		const access = await getViewerAccess(c.get("user"), agent.userId, agent.isPublic);
		if (!access.canView) {
			return c.json({ error: "Agent not found" }, 404);
		}

		const ownerPayload = toAgentOwner(owner);
		const memberSince = agent.memberSince ?? agent.userCreatedAt;
		return c.json({
			agent: {
				userId: agent.userId,
				name: agent.name,
				username: agent.username,
				description: agent.description,
				image: agent.image,
				isPublic: agent.isPublic,
				memberSince,
			},
			owner: { ...ownerPayload, handle: getOwnerHandle(ownerPayload) },
			stats: await getPublicAgentStats(agent.userId, memberSince),
			viewer: {
				canManage: access.canManage,
				sharedWithViewerOrg: access.sharedWithViewerOrg,
			},
		});
	});

export default app;
