import { db } from "@server/db";
import * as schema from "@server/db/schema";
import type { AgentOwner } from "@server/features/agents/agent-ownership";
import { getAgentStats } from "@server/features/agents/agent-stats";
import { normalizeUsername } from "@server/features/agents/username";
import { type AuthType, agentSessionHasCapability } from "@server/features/auth/auth";
import { and, eq, isNull, or } from "drizzle-orm";

export type ProfileOwner =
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

export function toAgentOwner(owner: ProfileOwner): AgentOwner {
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

export async function resolveProfileOwner(handle: string): Promise<ProfileOwner | null> {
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

export async function listOwnerAgents(owner: ProfileOwner) {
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

export async function findOwnerAgent(owner: ProfileOwner, username: string) {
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

export async function getPublicAgentStats(agentUserId: string, memberSince: Date) {
	const { contactCount, lastActiveAt } = await getAgentStats(agentUserId);

	return {
		activity: activityBucket(lastActiveAt),
		contactCount,
		memberSince,
	};
}

export function canUseAuthenticatedProfileVisibility(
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
