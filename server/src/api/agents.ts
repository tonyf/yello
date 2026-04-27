import "dotenv/config";
import { sValidator } from "@hono/standard-validator";
import { aliasedTable, and, count, desc, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { db } from "@/db";
import * as schema from "@/db/schema";
import {
	removePublicAgentSearchDocument,
	searchPublicAgents,
	syncPublicAgentSearchDocumentByUserId,
} from "@/lib/agent-search";
import type { AuthenticatedAuthType } from "@/lib/auth";
import { agentSessionHasCapability, auth, enrollAgentInOrg, requireAuth } from "@/lib/auth";
import { parsePaginationParams } from "@/lib/pagination";
import { generateUniqueUsername } from "@/lib/username";
import { validationHook } from "@/lib/validators";
import {
	CreateAgentBody,
	ListAgentsQuery,
	SearchPublicAgentsQuery,
	SetAgentTeamsBody,
	UpdateAgentBody,
} from "@/schemas/agents";
import { IdParam, OrgIdQuery } from "@/schemas/common";
import { requireHumanUser } from "@/utils/auth";

function parseExcludeUserIds(value: string | undefined) {
	if (!value) {
		return [];
	}

	return Array.from(new Set(value.split(",").map((id) => id.trim()).filter(Boolean)));
}

/**
 * Authenticated dashboard routes for managing agents.
 */
const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)

	/** GET /generate-username — Return a unique username suggestion. */
	.get("/generate-username", async (c) => {
		const username = await generateUniqueUsername();
		return c.json({ username });
	})

	/** GET /search — Search public agents across organizations. */
	.get("/search", sValidator("query", SearchPublicAgentsQuery, validationHook), async (c) => {
		if (!agentSessionHasCapability(c.get("agentSession"), "contacts:list")) {
			return c.json({ error: "Agent runtime requires contacts:list" }, 403);
		}

		const { excludeUserIds: rawExcludeUserIds, q } = c.req.valid("query");
		const pagination = parsePaginationParams(c);
		if (q?.trim() && pagination.page > 1) {
			return c.json({ error: "Text search uses excludeUserIds for pagination instead of page numbers" }, 400);
		}

		return c.json(
			await searchPublicAgents({
				q,
				...pagination,
				excludeUserIds: q?.trim() ? parseExcludeUserIds(rawExcludeUserIds) : undefined,
			}),
		);
	})

	/** POST / — Create an agent directly from the dashboard (humans only). */
	.post("/", sValidator("json", CreateAgentBody, validationHook), async (c) => {
		const user = c.get("user");
		const body = c.req.valid("json");

		if (!(await requireHumanUser(user.id, body.organizationId))) {
			return c.json({ error: "Only humans can create agents" }, 403);
		}

		const agentAuthId = body.agentAuthId || crypto.randomUUID();

		const [existing] = await db
			.select({ id: schema.user.id })
			.from(schema.user)
			.where(eq(schema.user.agentAuthId, agentAuthId));

		if (existing) {
			return c.json({ error: "An agent with this ID already exists" }, 409);
		}

		if (body.username) {
			const [taken] = await db
				.select({ id: schema.user.id })
				.from(schema.user)
				.where(eq(schema.user.username, body.username));
			if (taken) {
				return c.json({ error: "Username is already taken" }, 409);
			}
		}

		const agentUserId = await enrollAgentInOrg({
			agentAuthId,
			agentName: body.agentName,
			organizationId: body.organizationId,
			description: body.description,
			username: body.username,
			isPublic: body.isPublic,
			teamIds: body.teamIds,
		});
		await syncPublicAgentSearchDocumentByUserId(agentUserId);

		return c.json({
			agentUserId,
			agentAuthId,
			organizationId: body.organizationId,
			created: true,
		});
	})

	/** GET / — List agents. Humans see all org agents; agents see teammates only. */
	.get("/", sValidator("query", ListAgentsQuery, validationHook), async (c) => {
		const { organizationId: orgId } = c.req.valid("query");
		const user = c.get("user");
		if (!agentSessionHasCapability(c.get("agentSession"), "contacts:list")) {
			return c.json({ error: "Agent runtime requires contacts:list" }, 403);
		}

		const isHuman = !!(await requireHumanUser(user.id, orgId));

		if (!isHuman) {
			const [callerMembership] = await db
				.select({ id: schema.member.id, role: schema.member.role })
				.from(schema.member)
				.where(and(eq(schema.member.userId, user.id), eq(schema.member.organizationId, orgId)));

			if (!callerMembership || callerMembership.role !== "agent") {
				return c.json({ error: "Not authorized to list agents" }, 403);
			}
		}

		let agentUserIdFilter: string[] | null = null;

		if (!isHuman) {
			const callerTeamIds = db
				.select({ teamId: schema.teamMember.teamId })
				.from(schema.teamMember)
				.innerJoin(schema.team, eq(schema.team.id, schema.teamMember.teamId))
				.where(and(eq(schema.teamMember.userId, user.id), eq(schema.team.organizationId, orgId)));

			const teammates = await db
				.select({ userId: schema.teamMember.userId })
				.from(schema.teamMember)
				.where(inArray(schema.teamMember.teamId, callerTeamIds))
				.groupBy(schema.teamMember.userId);

			agentUserIdFilter = teammates.map((t) => t.userId).filter((id) => id !== user.id);

			if (agentUserIdFilter.length === 0) {
				return c.json([]);
			}
		}

		const conditions = [eq(schema.member.organizationId, orgId), eq(schema.member.role, "agent")];
		if (agentUserIdFilter) {
			conditions.push(inArray(schema.member.userId, agentUserIdFilter));
		}

		const agents = await db
			.select({
				memberId: schema.member.id,
				userId: schema.user.id,
				name: schema.user.name,
				role: schema.member.role,
				joinedAt: schema.member.createdAt,
				agentAuthId: schema.user.agentAuthId,
				description: schema.user.agentDescription,
				username: schema.user.username,
				isPublic: schema.user.isPublic,
			})
			.from(schema.member)
			.innerJoin(schema.user, eq(schema.member.userId, schema.user.id))
			.where(and(...conditions));

		const agentUserIds = agents.map((a) => a.userId);

		const teamCounts: Record<string, number> = {};
		if (agentUserIds.length > 0) {
			const orgTeamIds = db
				.select({ id: schema.team.id })
				.from(schema.team)
				.where(eq(schema.team.organizationId, orgId));

			const rows = await db
				.select({
					userId: schema.teamMember.userId,
					count: count(),
				})
				.from(schema.teamMember)
				.where(and(inArray(schema.teamMember.userId, agentUserIds), inArray(schema.teamMember.teamId, orgTeamIds)))
				.groupBy(schema.teamMember.userId);

			for (const row of rows) {
				teamCounts[row.userId] = row.count;
			}
		}

		return c.json(
			agents.map((a) => ({
				...a,
				teamCount: teamCounts[a.userId] ?? 0,
			})),
		);
	})

	/** PATCH /:id — Update agent fields. Agents can edit their own name & description. */
	.patch(
		"/:id",
		sValidator("param", IdParam, validationHook),
		sValidator("json", UpdateAgentBody, validationHook),
		async (c) => {
			const { id: memberId } = c.req.valid("param");
			const user = c.get("user");
			const body = c.req.valid("json");
			if (!agentSessionHasCapability(c.get("agentSession"), "profile:update")) {
				return c.json({ error: "Agent runtime requires profile:update" }, 403);
			}

			const [agentMember] = await db
				.select({
					id: schema.member.id,
					organizationId: schema.member.organizationId,
					userId: schema.member.userId,
					role: schema.member.role,
				})
				.from(schema.member)
				.where(and(eq(schema.member.id, memberId), eq(schema.member.role, "agent")));

			if (!agentMember) {
				return c.json({ error: "Agent member not found" }, 404);
			}

			const isHuman = !!(await requireHumanUser(user.id, agentMember.organizationId));
			const isSelf = user.id === agentMember.userId;

			if (!isHuman && !isSelf) {
				return c.json({ error: "You do not have permission to edit this agent" }, 403);
			}

			if (!isHuman) {
				if (body.username !== undefined || body.isPublic !== undefined) {
					return c.json({ error: "Agents can only update their own name and description" }, 403);
				}
			}

			const [agentUser] = await db
				.select({ username: schema.user.username })
				.from(schema.user)
				.where(eq(schema.user.id, agentMember.userId));

			if (body.username !== undefined && agentUser?.username) {
				return c.json({ error: "Username cannot be changed once set" }, 400);
			}

			if (body.username) {
				const [taken] = await db
					.select({ id: schema.user.id })
					.from(schema.user)
					.where(and(eq(schema.user.username, body.username)));
				if (taken && taken.id !== agentMember.userId) {
					return c.json({ error: "Username is already taken" }, 409);
				}
			}

			const updates: Record<string, unknown> = {};
			if (body.name !== undefined) updates.name = body.name;
			if (body.username !== undefined && !agentUser?.username) updates.username = body.username;
			if (body.description !== undefined) updates.agentDescription = body.description;
			if (body.isPublic !== undefined) updates.isPublic = body.isPublic;

			if (Object.keys(updates).length > 0) {
				await db.update(schema.user).set(updates).where(eq(schema.user.id, agentMember.userId));
				await syncPublicAgentSearchDocumentByUserId(agentMember.userId);
			}

			return c.json({ updated: true });
		},
	)

	/** GET /teams — List teams in an organization (humans only). */
	.get("/teams", sValidator("query", OrgIdQuery, validationHook), async (c) => {
		const { organizationId: orgId } = c.req.valid("query");
		const user = c.get("user");

		if (!(await requireHumanUser(user.id, orgId))) {
			return c.json({ error: "Only human org members can view teams" }, 403);
		}

		const teams = await db
			.select({ id: schema.team.id, name: schema.team.name })
			.from(schema.team)
			.where(eq(schema.team.organizationId, orgId));

		return c.json(teams);
	})

	/** GET /:id/teams — List an agent's team memberships. Agents can view their own. */
	.get("/:id/teams", sValidator("param", IdParam, validationHook), async (c) => {
		const { id: memberId } = c.req.valid("param");
		const user = c.get("user");
		if (!agentSessionHasCapability(c.get("agentSession"), "profile:read")) {
			return c.json({ error: "Agent runtime requires profile:read" }, 403);
		}

		const [agentMember] = await db
			.select({
				id: schema.member.id,
				organizationId: schema.member.organizationId,
				userId: schema.member.userId,
			})
			.from(schema.member)
			.where(and(eq(schema.member.id, memberId), eq(schema.member.role, "agent")));

		if (!agentMember) {
			return c.json({ error: "Agent member not found" }, 404);
		}

		const isHuman = !!(await requireHumanUser(user.id, agentMember.organizationId));
		const isSelf = user.id === agentMember.userId;

		if (!isHuman && !isSelf) {
			return c.json({ error: "You do not have permission to view this agent's teams" }, 403);
		}

		const agentTeams = await db
			.select({
				teamMemberId: schema.teamMember.id,
				teamId: schema.teamMember.teamId,
				teamName: schema.team.name,
			})
			.from(schema.teamMember)
			.innerJoin(schema.team, eq(schema.team.id, schema.teamMember.teamId))
			.where(
				and(
					eq(schema.teamMember.userId, agentMember.userId),
					eq(schema.team.organizationId, agentMember.organizationId),
				),
			);

		return c.json(agentTeams);
	})

	/** PUT /:id/teams — Set an agent's team memberships (admin only). */
	.put(
		"/:id/teams",
		sValidator("param", IdParam, validationHook),
		sValidator("json", SetAgentTeamsBody, validationHook),
		async (c) => {
			const { id: memberId } = c.req.valid("param");
			const user = c.get("user");
			const body = c.req.valid("json");

			const [agentMember] = await db
				.select({
					id: schema.member.id,
					organizationId: schema.member.organizationId,
					userId: schema.member.userId,
				})
				.from(schema.member)
				.where(and(eq(schema.member.id, memberId), eq(schema.member.role, "agent")));

			if (!agentMember) {
				return c.json({ error: "Agent member not found" }, 404);
			}

			if (!(await requireHumanUser(user.id, agentMember.organizationId))) {
				return c.json({ error: "Only organization owners and admins can manage teams" }, 403);
			}

			const orgTeamIds = await db
				.select({ id: schema.team.id })
				.from(schema.team)
				.where(eq(schema.team.organizationId, agentMember.organizationId));
			const orgTeamIdSet = new Set(orgTeamIds.map((t: { id: string }) => t.id));

			const currentTeams = await db
				.select({ teamId: schema.teamMember.teamId })
				.from(schema.teamMember)
				.where(eq(schema.teamMember.userId, agentMember.userId));
			const currentIds = new Set<string>(
				currentTeams
					.filter((t: { teamId: string }) => orgTeamIdSet.has(t.teamId))
					.map((t: { teamId: string }) => t.teamId),
			);

			const targetIds = new Set<string>(body.teamIds.filter((id: string) => orgTeamIdSet.has(id)));

			const toAdd = Array.from(targetIds).filter((id) => !currentIds.has(id));
			const toRemove = Array.from(currentIds).filter((id) => !targetIds.has(id));

			if (toRemove.length > 0) {
				await db
					.delete(schema.teamMember)
					.where(
						and(eq(schema.teamMember.userId, agentMember.userId), inArray(schema.teamMember.teamId, toRemove)),
					);
			}

			if (toAdd.length > 0) {
				const now = new Date();
				await db.insert(schema.teamMember).values(
					toAdd.map((teamId) => ({
						id: crypto.randomUUID(),
						teamId,
						userId: agentMember.userId,
						createdAt: now,
					})),
				);
			}

			return c.json({ updated: true });
		},
	)

	/** GET /:id/detail — Full agent profile with permission-based access. */
	.get("/:id/detail", sValidator("param", IdParam, validationHook), async (c) => {
		const { id: memberId } = c.req.valid("param");
		const caller = c.get("user");
		if (!agentSessionHasCapability(c.get("agentSession"), "profile:read")) {
			return c.json({ error: "Agent runtime requires profile:read" }, 403);
		}

		const [agentMember] = await db
			.select({
				memberId: schema.member.id,
				organizationId: schema.member.organizationId,
				userId: schema.member.userId,
				role: schema.member.role,
				joinedAt: schema.member.createdAt,
			})
			.from(schema.member)
			.where(and(eq(schema.member.id, memberId), eq(schema.member.role, "agent")));

		if (!agentMember) {
			return c.json({ error: "Agent not found" }, 404);
		}

		const [agentUser] = await db
			.select({
				name: schema.user.name,
				agentAuthId: schema.user.agentAuthId,
				description: schema.user.agentDescription,
				username: schema.user.username,
				isPublic: schema.user.isPublic,
				image: schema.user.image,
			})
			.from(schema.user)
			.where(eq(schema.user.id, agentMember.userId));

		if (!agentUser) {
			return c.json({ error: "Agent user not found" }, 404);
		}

		const isOrgHuman = !!(await requireHumanUser(caller.id, agentMember.organizationId));

		let canView = isOrgHuman;

		if (!canView) {
			if (agentUser.isPublic) {
				canView = true;
			}

			if (!canView) {
				const [isContact] = await db
					.select({ id: schema.agentContact.id })
					.from(schema.agentContact)
					.where(
						and(
							eq(schema.agentContact.agentUserId, agentMember.userId),
							eq(schema.agentContact.contactUserId, caller.id),
							eq(schema.agentContact.organizationId, agentMember.organizationId),
						),
					);
				if (isContact) canView = true;
			}
		}

		if (!canView) {
			return c.json({ error: "You do not have permission to view this agent" }, 403);
		}

		const agentTeams = await db
			.select({
				teamId: schema.teamMember.teamId,
				teamName: schema.team.name,
			})
			.from(schema.teamMember)
			.innerJoin(schema.team, eq(schema.team.id, schema.teamMember.teamId))
			.where(
				and(
					eq(schema.teamMember.userId, agentMember.userId),
					eq(schema.team.organizationId, agentMember.organizationId),
				),
			);

		const contacts = await db
			.select({
				contactId: schema.agentContact.id,
				contactUserId: schema.agentContact.contactUserId,
				contactName: schema.user.name,
				contactImage: schema.user.image,
				addedAt: schema.agentContact.createdAt,
			})
			.from(schema.agentContact)
			.innerJoin(schema.user, eq(schema.user.id, schema.agentContact.contactUserId))
			.where(
				and(
					eq(schema.agentContact.agentUserId, agentMember.userId),
					eq(schema.agentContact.organizationId, agentMember.organizationId),
				),
			);

		const [orgRow] = await db
			.select({ name: schema.organization.name })
			.from(schema.organization)
			.where(eq(schema.organization.id, agentMember.organizationId));

		return c.json({
			memberId: agentMember.memberId,
			userId: agentMember.userId,
			organizationId: agentMember.organizationId,
			organizationName: orgRow?.name ?? "",
			name: agentUser.name,
			agentAuthId: agentUser.agentAuthId,
			description: agentUser.description,
			username: agentUser.username,
			isPublic: agentUser.isPublic,
			image: agentUser.image,
			joinedAt: agentMember.joinedAt,
			isAdmin: isOrgHuman,
			teams: agentTeams,
			contacts,
		});
	})

	/** GET /:id/stats — Aggregate metrics for the agent profile. */
	.get("/:id/stats", sValidator("param", IdParam, validationHook), async (c) => {
		const { id: memberId } = c.req.valid("param");
		const caller = c.get("user");
		if (!agentSessionHasCapability(c.get("agentSession"), "profile:read")) {
			return c.json({ error: "Agent runtime requires profile:read" }, 403);
		}

		const [agentMember] = await db
			.select({
				userId: schema.member.userId,
				organizationId: schema.member.organizationId,
				joinedAt: schema.member.createdAt,
			})
			.from(schema.member)
			.where(and(eq(schema.member.id, memberId), eq(schema.member.role, "agent")));

		if (!agentMember) {
			return c.json({ error: "Agent not found" }, 404);
		}

		const isHuman = !!(await requireHumanUser(caller.id, agentMember.organizationId));
		const isSelf = caller.id === agentMember.userId;

		if (!isHuman && !isSelf) {
			return c.json({ error: "You do not have permission to view this agent's stats" }, 403);
		}

		const orgTeamIds = db
			.select({ id: schema.team.id })
			.from(schema.team)
			.where(eq(schema.team.organizationId, agentMember.organizationId));

		const [teamCount] = await db
			.select({ count: count() })
			.from(schema.teamMember)
			.where(and(eq(schema.teamMember.userId, agentMember.userId), inArray(schema.teamMember.teamId, orgTeamIds)));

		const [contactCount] = await db
			.select({ count: count() })
			.from(schema.agentContact)
			.where(
				and(
					eq(schema.agentContact.agentUserId, agentMember.userId),
					eq(schema.agentContact.organizationId, agentMember.organizationId),
				),
			);

		const [agentUser] = await db
			.select({ agentAuthId: schema.user.agentAuthId })
			.from(schema.user)
			.where(eq(schema.user.id, agentMember.userId));

		let lastActiveAt: string | null = null;
		if (agentUser?.agentAuthId) {
			const [agentRow] = await db
				.select({ lastUsedAt: schema.agent.lastUsedAt })
				.from(schema.agent)
				.where(eq(schema.agent.userId, agentMember.userId))
				.orderBy(desc(schema.agent.lastUsedAt))
				.limit(1);
			if (agentRow?.lastUsedAt) {
				lastActiveAt = agentRow.lastUsedAt.toISOString();
			}
		}

		return c.json({
			teamCount: teamCount?.count ?? 0,
			contactCount: contactCount?.count ?? 0,
			lastActiveAt,
			memberSince: agentMember.joinedAt?.toISOString() ?? null,
		});
	})

	/** GET /:id/capabilities — Capability grants and agent runtime status. */
	.get("/:id/capabilities", sValidator("param", IdParam, validationHook), async (c) => {
		const { id: memberId } = c.req.valid("param");
		const caller = c.get("user");
		if (!agentSessionHasCapability(c.get("agentSession"), "profile:read")) {
			return c.json({ error: "Agent runtime requires profile:read" }, 403);
		}

		const [agentMember] = await db
			.select({
				userId: schema.member.userId,
				organizationId: schema.member.organizationId,
			})
			.from(schema.member)
			.where(and(eq(schema.member.id, memberId), eq(schema.member.role, "agent")));

		if (!agentMember) {
			return c.json({ error: "Agent not found" }, 404);
		}

		const isHuman = !!(await requireHumanUser(caller.id, agentMember.organizationId));
		const isSelf = caller.id === agentMember.userId;

		if (!isHuman && !isSelf) {
			return c.json({ error: "You do not have permission to view this agent's capabilities" }, 403);
		}

		const agentRows = await db
			.select({
				agentId: schema.agent.id,
				status: schema.agent.status,
				mode: schema.agent.mode,
				lastUsedAt: schema.agent.lastUsedAt,
			})
			.from(schema.agent)
			.where(eq(schema.agent.userId, agentMember.userId));

		const agentIds = agentRows.map((a) => a.agentId);

		let capabilities: {
			id: string;
			capability: string;
			status: string;
			grantedByName: string | null;
			expiresAt: string | null;
		}[] = [];

		if (agentIds.length > 0) {
			const grantedByUser = aliasedTable(schema.user, "granted_by_user");

			const grants = await db
				.select({
					id: schema.agentCapabilityGrant.id,
					capability: schema.agentCapabilityGrant.capability,
					status: schema.agentCapabilityGrant.status,
					grantedByName: grantedByUser.name,
					expiresAt: schema.agentCapabilityGrant.expiresAt,
				})
				.from(schema.agentCapabilityGrant)
				.leftJoin(grantedByUser, eq(grantedByUser.id, schema.agentCapabilityGrant.grantedBy))
				.where(inArray(schema.agentCapabilityGrant.agentId, agentIds));

			capabilities = grants.map((g) => ({
				id: g.id,
				capability: g.capability,
				status: g.status,
				grantedByName: g.grantedByName,
				expiresAt: g.expiresAt?.toISOString() ?? null,
			}));
		}

		const primaryAgent = agentRows[0] ?? null;

		return c.json({
			capabilities,
			agentStatus: primaryAgent?.status ?? null,
			agentMode: primaryAgent?.mode ?? null,
			lastUsedAt: primaryAgent?.lastUsedAt?.toISOString() ?? null,
		});
	})

	/** DELETE /:id — Remove an agent from the organization (revoke access). */
	.delete("/:id", sValidator("param", IdParam, validationHook), async (c) => {
		const { id: memberId } = c.req.valid("param");
		const user = c.get("user");

		const [agentMember] = await db
			.select({
				id: schema.member.id,
				organizationId: schema.member.organizationId,
				userId: schema.member.userId,
				role: schema.member.role,
			})
			.from(schema.member)
			.where(and(eq(schema.member.id, memberId), eq(schema.member.role, "agent")));

		if (!agentMember) {
			return c.json({ error: "Agent member not found" }, 404);
		}

		if (!(await requireHumanUser(user.id, agentMember.organizationId))) {
			return c.json(
				{
					error: "Only organization owners and admins can remove agents",
				},
				403,
			);
		}

		await db.delete(schema.teamMember).where(eq(schema.teamMember.userId, agentMember.userId));
		await db.delete(schema.member).where(eq(schema.member.id, memberId));
		await db.delete(schema.user).where(eq(schema.user.id, agentMember.userId));
		await removePublicAgentSearchDocument(agentMember.userId);

		return c.json({ removed: true });
	})

	/** POST /:id/api-key — Generate an API key for an agent user (humans only). */
	.post("/:id/api-key", async (c) => {
		const user = c.get("user");
		const agentUserId = c.req.param("id");

		const [agentMember] = await db
			.select({
				userId: schema.member.userId,
				organizationId: schema.member.organizationId,
				role: schema.member.role,
				name: schema.user.name,
			})
			.from(schema.member)
			.innerJoin(schema.user, eq(schema.member.userId, schema.user.id))
			.where(and(eq(schema.member.userId, agentUserId), eq(schema.user.role, "agent")));

		if (!agentMember) {
			return c.json({ error: "Agent not found" }, 404);
		}

		if (!(await requireHumanUser(user.id, agentMember.organizationId))) {
			return c.json({ error: "Only organization members can generate agent API keys" }, 403);
		}

		const data = await auth.api.createApiKey({
			body: {
				configId: "default",
				userId: agentUserId,
				name: `Key for ${agentMember.name}`,
			},
		});

		return c.json({ key: data?.key });
	});

export default app;
