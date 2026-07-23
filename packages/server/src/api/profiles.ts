import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { getAgentViewerAccess, getAgentViewerAccessMap } from "@server/lib/agents/agent-access";
import { type AgentOwner, getOwnerHandle } from "@server/lib/agents/agent-ownership";
import { getAgentStats } from "@server/lib/agents/agent-stats";
import { normalizeUsername } from "@server/lib/agents/username";
import { type AuthType, agentSessionHasCapability } from "@server/lib/auth/auth";
import { apiApp } from "@server/lib/platform/hono";
import { validationHook } from "@server/lib/platform/validators";
import { openApiErrorResponses, openApiJsonResponse } from "@server/schemas/common";
import { AgentProfileResponse, ProfileResponse } from "@server/schemas/profiles";
import { and, count, eq, isNull, or } from "drizzle-orm";
import { describeRoute, validator as sValidator } from "hono-openapi";
import * as v from "valibot";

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
			createdAt: Date;
	  };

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
			createdAt: schema.organization.createdAt,
		})
		.from(schema.organization)
		.where(eq(schema.organization.slug, normalizedHandle))
		.limit(1);

	if (!organization) {
		return null;
	}

	return {
		type: "organization",
		id: organization.id,
		name: organization.name,
		slug: organization.slug,
		logo: organization.logo,
		createdAt: organization.createdAt,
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
	const { contactCount, lastActiveAt } = await getAgentStats(agentUserId);

	return {
		activity: activityBucket(lastActiveAt),
		contactCount,
		memberSince,
	};
}

function canUseAuthenticatedProfileVisibility(
	c: { get: (key: "user" | "agentSession") => AuthType["user"] | AuthType["agentSession"] },
	agent: { userId: string; isPublic: boolean | null },
) {
	if (agent.isPublic === true) return true;
	const viewer = c.get("user") as AuthType["user"];
	if (!viewer) return true;
	const isSelf = viewer.id === agent.userId;
	return agentSessionHasCapability(c.get("agentSession") as AuthType["agentSession"], "profile:read", {
		targetUserId: agent.userId,
		agentUserId: viewer.id,
		isSelf,
		scope: isSelf ? "self" : "owner",
	});
}

const app = apiApp()
	.get(
		"/:handle",
		describeRoute({
			description: "Return a public user or organization profile and its visible agents.",
			responses: {
				"200": openApiJsonResponse("Profile", ProfileResponse),
				...openApiErrorResponses([404]),
			},
		}),
		sValidator("param", ProfileHandleParam, validationHook),
		async (c) => {
			const { handle } = c.req.valid("param");
			const owner = await resolveProfileOwner(handle);

			if (!owner) {
				return c.json({ error: "Profile not found" }, 404);
			}

			const viewer = c.get("user");
			const agents = await listOwnerAgents(owner);
			const accessMap = await getAgentViewerAccessMap(viewer, agents);
			const visibleAgents = agents
				.filter((agent) => accessMap.get(agent.userId)?.canView && canUseAuthenticatedProfileVisibility(c, agent))
				.map((agent) => ({
					userId: agent.userId,
					name: agent.name,
					username: agent.username,
					description: agent.description,
					image: agent.image,
					isPublic: agent.isPublic,
				}));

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
		},
	)
	.get(
		"/:handle/:username",
		describeRoute({
			description: "Return a visible public agent profile under a user or organization owner.",
			responses: {
				"200": openApiJsonResponse("Agent profile", AgentProfileResponse),
				...openApiErrorResponses([404]),
			},
		}),
		sValidator("param", AgentProfileParam, validationHook),
		async (c) => {
			const { handle, username } = c.req.valid("param");
			const owner = await resolveProfileOwner(handle);

			if (!owner) {
				return c.json({ error: "Profile not found" }, 404);
			}

			const agent = await findOwnerAgent(owner, normalizeUsername(username));
			if (!agent) {
				return c.json({ error: "Agent not found" }, 404);
			}

			const access = await getAgentViewerAccess(c.get("user"), agent.userId, agent.isPublic);
			if (!access.canView || !canUseAuthenticatedProfileVisibility(c, agent)) {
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
		},
	);

export default app;
