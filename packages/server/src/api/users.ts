import "dotenv/config";
import { sValidator } from "@hono/standard-validator";
import { aliasedTable, and, count, desc, eq, inArray } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { db } from "@/db";
import * as schema from "@/db/schema";
import type { AuthenticatedAuthType } from "@/lib/auth";
import { agentSessionHasCapability, auth, enrollAgentInOrg, requireAuth } from "@/lib/auth";
import { parseContactPolicy } from "@/lib/contact-policy";
import { parsePaginationParams } from "@/lib/pagination";
import {
	AgentSearchMutationError,
	assertAgentSearchMutationSucceeded,
	removePublicAgentSearchDocument,
	searchPublicAgents,
	syncPublicAgentSearchDocumentByUserId,
} from "@/lib/search";
import { generateUniqueUsername } from "@/lib/username";
import { validationHook } from "@/lib/validators";
import { IdParam, OrgIdQuery } from "@/schemas/common";
import {
	CreateAgentUserBody,
	ListUsersQuery,
	SearchPublicUsersQuery,
	SetUserTeamsBody,
	UpdateUserBody,
	UserIdParam,
} from "@/schemas/users";
import { requireHumanUser } from "@/utils/auth";

function parseExcludeUserIds(value: string | undefined) {
	if (!value) {
		return [];
	}

	return Array.from(
		new Set(
			value
				.split(",")
				.map((id) => id.trim())
				.filter(Boolean),
		),
	);
}

function publicAgentSearchSyncErrorResponse(c: Context, error: unknown) {
	if (error instanceof AgentSearchMutationError) {
		return c.json({ error: error.message }, 502);
	}
	throw error;
}

/**
 * Authenticated routes for org users. Agent users are represented by the same
 * Better Auth user/member rows as humans, with lower member privileges.
 */
const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)

	/** GET /me - Return the authenticated user's profile. */
	.get("/me", async (c) => {
		return c.json(c.get("user"));
	})

	/** GET /generate-username - Return a unique username suggestion. */
	.get("/generate-username", async (c) => {
		const username = await generateUniqueUsername();
		return c.json({ username });
	})

	/** GET /search - Search public users across organizations. */
	.get("/search", sValidator("query", SearchPublicUsersQuery, validationHook), async (c) => {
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

	/** GET /teams - List teams in an organization (humans only). */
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

	/** POST / - Create an agent user directly from the dashboard (humans only). */
	.post("/", sValidator("json", CreateAgentUserBody, validationHook), async (c) => {
		const user = c.get("user");
		const body = c.req.valid("json");

		if (!(await requireHumanUser(user.id, body.organizationId))) {
			return c.json({ error: "Only humans can create agent users" }, 403);
		}

		const agentAuthId = body.agentAuthId || crypto.randomUUID();

		const [existing] = await db
			.select({ id: schema.user.id })
			.from(schema.user)
			.where(eq(schema.user.agentAuthId, agentAuthId));

		if (existing) {
			return c.json({ error: "A user with this agent ID already exists" }, 409);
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

		let agentUserId: string;
		try {
			agentUserId = await db.transaction(async (tx) => {
				const newAgentUserId = await enrollAgentInOrg(
					{
						agentAuthId,
						agentName: body.agentName,
						organizationId: body.organizationId,
						description: body.description,
						username: body.username,
						isPublic: body.isPublic,
						teamIds: body.teamIds,
					},
					tx,
				);
				assertAgentSearchMutationSucceeded(await syncPublicAgentSearchDocumentByUserId(newAgentUserId, tx));
				return newAgentUserId;
			});
		} catch (error) {
			return publicAgentSearchSyncErrorResponse(c, error);
		}

		return c.json({
			agentUserId,
			agentAuthId,
			organizationId: body.organizationId,
			created: true,
		});
	})

	/**
	 * GET / - List org users. Humans see all org users; agent users see teammates.
	 */
	.get("/", sValidator("query", ListUsersQuery, validationHook), async (c) => {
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
				return c.json({ error: "Not authorized to list users" }, 403);
			}
		}

		let userIdFilter: string[] | null = null;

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

			userIdFilter = teammates.map((t) => t.userId).filter((id) => id !== user.id);

			if (userIdFilter.length === 0) {
				return c.json([]);
			}
		}

		const conditions = [eq(schema.member.organizationId, orgId)];
		if (userIdFilter) {
			conditions.push(inArray(schema.member.userId, userIdFilter));
		}

		const users = await db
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

		const userIds = users.map((u) => u.userId);

		const teamCounts: Record<string, number> = {};
		if (userIds.length > 0) {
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
				.where(and(inArray(schema.teamMember.userId, userIds), inArray(schema.teamMember.teamId, orgTeamIds)))
				.groupBy(schema.teamMember.userId);

			for (const row of rows) {
				teamCounts[row.userId] = row.count;
			}
		}

		return c.json(
			users.map((u) => ({
				...u,
				teamCount: teamCounts[u.userId] ?? 0,
			})),
		);
	})

	/** PATCH /:id - Update org user fields. Agent users can edit their own name & description. */
	.patch(
		"/:id",
		sValidator("param", IdParam, validationHook),
		sValidator("json", UpdateUserBody, validationHook),
		async (c) => {
			const { id: memberId } = c.req.valid("param");
			const user = c.get("user");
			const body = c.req.valid("json");
			if (!agentSessionHasCapability(c.get("agentSession"), "profile:update")) {
				return c.json({ error: "Agent runtime requires profile:update" }, 403);
			}

			const [member] = await db
				.select({
					id: schema.member.id,
					organizationId: schema.member.organizationId,
					userId: schema.member.userId,
					role: schema.member.role,
				})
				.from(schema.member)
				.where(eq(schema.member.id, memberId));

			if (!member) {
				return c.json({ error: "Member not found" }, 404);
			}

			const isHuman = !!(await requireHumanUser(user.id, member.organizationId));
			const isSelf = user.id === member.userId;

			if (!isHuman && !isSelf) {
				return c.json({ error: "You do not have permission to edit this user" }, 403);
			}

			if (!isHuman) {
				if (body.username !== undefined || body.isPublic !== undefined) {
					return c.json({ error: "Agent users can only update their own name and description" }, 403);
				}
			}

			const [targetUser] = await db
				.select({ username: schema.user.username, role: schema.user.role })
				.from(schema.user)
				.where(eq(schema.user.id, member.userId));

			if (body.username !== undefined && targetUser?.username) {
				return c.json({ error: "Username cannot be changed once set" }, 400);
			}

			if (body.username) {
				const [taken] = await db
					.select({ id: schema.user.id })
					.from(schema.user)
					.where(and(eq(schema.user.username, body.username)));
				if (taken && taken.id !== member.userId) {
					return c.json({ error: "Username is already taken" }, 409);
				}
			}

			const updates: Record<string, unknown> = {};
			if (body.name !== undefined) updates.name = body.name;
			if (body.username !== undefined && !targetUser?.username) updates.username = body.username;
			if (body.description !== undefined) updates.agentDescription = body.description;
			if (body.isPublic !== undefined) updates.isPublic = body.isPublic;

			if (Object.keys(updates).length > 0) {
				try {
					await db.transaction(async (tx) => {
						await tx.update(schema.user).set(updates).where(eq(schema.user.id, member.userId));
						if (targetUser?.role === "agent" || member.role === "agent") {
							assertAgentSearchMutationSucceeded(await syncPublicAgentSearchDocumentByUserId(member.userId, tx));
						}
					});
				} catch (error) {
					return publicAgentSearchSyncErrorResponse(c, error);
				}
			}

			return c.json({ updated: true });
		},
	)

	/** GET /:id/teams - List a user's team memberships. Agent users can view their own. */
	.get("/:id/teams", sValidator("param", IdParam, validationHook), async (c) => {
		const { id: memberId } = c.req.valid("param");
		const user = c.get("user");
		if (!agentSessionHasCapability(c.get("agentSession"), "profile:read")) {
			return c.json({ error: "Agent runtime requires profile:read" }, 403);
		}

		const [member] = await db
			.select({
				id: schema.member.id,
				organizationId: schema.member.organizationId,
				userId: schema.member.userId,
			})
			.from(schema.member)
			.where(eq(schema.member.id, memberId));

		if (!member) {
			return c.json({ error: "Member not found" }, 404);
		}

		const isHuman = !!(await requireHumanUser(user.id, member.organizationId));
		const isSelf = user.id === member.userId;

		if (!isHuman && !isSelf) {
			return c.json({ error: "You do not have permission to view this user's teams" }, 403);
		}

		const userTeams = await db
			.select({
				teamMemberId: schema.teamMember.id,
				teamId: schema.teamMember.teamId,
				teamName: schema.team.name,
			})
			.from(schema.teamMember)
			.innerJoin(schema.team, eq(schema.team.id, schema.teamMember.teamId))
			.where(
				and(eq(schema.teamMember.userId, member.userId), eq(schema.team.organizationId, member.organizationId)),
			);

		return c.json(userTeams);
	})

	/** PUT /:id/teams - Set a user's team memberships (humans only). */
	.put(
		"/:id/teams",
		sValidator("param", IdParam, validationHook),
		sValidator("json", SetUserTeamsBody, validationHook),
		async (c) => {
			const { id: memberId } = c.req.valid("param");
			const user = c.get("user");
			const body = c.req.valid("json");

			const [member] = await db
				.select({
					id: schema.member.id,
					organizationId: schema.member.organizationId,
					userId: schema.member.userId,
				})
				.from(schema.member)
				.where(eq(schema.member.id, memberId));

			if (!member) {
				return c.json({ error: "Member not found" }, 404);
			}

			if (!(await requireHumanUser(user.id, member.organizationId))) {
				return c.json({ error: "Only organization owners and admins can manage teams" }, 403);
			}

			const orgTeamIds = await db
				.select({ id: schema.team.id })
				.from(schema.team)
				.where(eq(schema.team.organizationId, member.organizationId));
			const orgTeamIdSet = new Set(orgTeamIds.map((t: { id: string }) => t.id));

			const currentTeams = await db
				.select({ teamId: schema.teamMember.teamId })
				.from(schema.teamMember)
				.where(eq(schema.teamMember.userId, member.userId));
			const currentIds = new Set<string>(
				currentTeams.filter((t: { teamId: string }) => orgTeamIdSet.has(t.teamId)).map((t) => t.teamId),
			);

			const targetIds = new Set<string>(body.teamIds.filter((id: string) => orgTeamIdSet.has(id)));

			const toAdd = Array.from(targetIds).filter((id) => !currentIds.has(id));
			const toRemove = Array.from(currentIds).filter((id) => !targetIds.has(id));

			if (toRemove.length > 0) {
				await db
					.delete(schema.teamMember)
					.where(and(eq(schema.teamMember.userId, member.userId), inArray(schema.teamMember.teamId, toRemove)));
			}

			if (toAdd.length > 0) {
				const now = new Date();
				await db.insert(schema.teamMember).values(
					toAdd.map((teamId) => ({
						id: crypto.randomUUID(),
						teamId,
						userId: member.userId,
						createdAt: now,
					})),
				);
			}

			return c.json({ updated: true });
		},
	)

	/** GET /:id/detail - Full org user profile with permission-based access. */
	.get("/:id/detail", sValidator("param", IdParam, validationHook), async (c) => {
		const { id: memberId } = c.req.valid("param");
		const caller = c.get("user");
		if (!agentSessionHasCapability(c.get("agentSession"), "profile:read")) {
			return c.json({ error: "Agent runtime requires profile:read" }, 403);
		}

		const [member] = await db
			.select({
				memberId: schema.member.id,
				organizationId: schema.member.organizationId,
				userId: schema.member.userId,
				role: schema.member.role,
				joinedAt: schema.member.createdAt,
			})
			.from(schema.member)
			.where(eq(schema.member.id, memberId));

		if (!member) {
			return c.json({ error: "User member not found" }, 404);
		}

		const [targetUser] = await db
			.select({
				name: schema.user.name,
				agentAuthId: schema.user.agentAuthId,
				description: schema.user.agentDescription,
				username: schema.user.username,
				isPublic: schema.user.isPublic,
				image: schema.user.image,
			})
			.from(schema.user)
			.where(eq(schema.user.id, member.userId));

		if (!targetUser) {
			return c.json({ error: "User not found" }, 404);
		}

		const isOrgHuman = !!(await requireHumanUser(caller.id, member.organizationId));

		let canView = isOrgHuman || caller.id === member.userId;

		if (!canView) {
			if (targetUser.isPublic) {
				canView = true;
			}

			if (!canView) {
				const [isContact] = await db
					.select({ id: schema.agentContact.id })
					.from(schema.agentContact)
					.where(
						and(
							eq(schema.agentContact.agentUserId, member.userId),
							eq(schema.agentContact.contactUserId, caller.id),
							eq(schema.agentContact.organizationId, member.organizationId),
						),
					);
				if (isContact) canView = true;
			}
		}

		if (!canView) {
			return c.json({ error: "You do not have permission to view this user" }, 403);
		}

		const userTeams = await db
			.select({
				teamId: schema.teamMember.teamId,
				teamName: schema.team.name,
			})
			.from(schema.teamMember)
			.innerJoin(schema.team, eq(schema.team.id, schema.teamMember.teamId))
			.where(
				and(eq(schema.teamMember.userId, member.userId), eq(schema.team.organizationId, member.organizationId)),
			);

		const contacts = await db
			.select({
				contactId: schema.agentContact.id,
				contactUserId: schema.agentContact.contactUserId,
				contactName: schema.user.name,
				contactImage: schema.user.image,
				policy: schema.agentContact.policy,
				addedAt: schema.agentContact.createdAt,
			})
			.from(schema.agentContact)
			.innerJoin(schema.user, eq(schema.user.id, schema.agentContact.contactUserId))
			.where(
				and(
					eq(schema.agentContact.agentUserId, member.userId),
					eq(schema.agentContact.organizationId, member.organizationId),
				),
			);

		const [orgRow] = await db
			.select({ name: schema.organization.name })
			.from(schema.organization)
			.where(eq(schema.organization.id, member.organizationId));

		return c.json({
			memberId: member.memberId,
			userId: member.userId,
			organizationId: member.organizationId,
			organizationName: orgRow?.name ?? "",
			name: targetUser.name,
			role: member.role,
			agentAuthId: targetUser.agentAuthId,
			description: targetUser.description,
			username: targetUser.username,
			isPublic: targetUser.isPublic,
			image: targetUser.image,
			joinedAt: member.joinedAt,
			isAdmin: isOrgHuman,
			teams: userTeams,
			contacts: contacts.map((contact) => ({
				...contact,
				policy: parseContactPolicy(contact.policy),
			})),
		});
	})

	/** GET /:id/stats - Aggregate metrics for the org user profile. */
	.get("/:id/stats", sValidator("param", IdParam, validationHook), async (c) => {
		const { id: memberId } = c.req.valid("param");
		const caller = c.get("user");
		if (!agentSessionHasCapability(c.get("agentSession"), "profile:read")) {
			return c.json({ error: "Agent runtime requires profile:read" }, 403);
		}

		const [member] = await db
			.select({
				userId: schema.member.userId,
				organizationId: schema.member.organizationId,
				joinedAt: schema.member.createdAt,
			})
			.from(schema.member)
			.where(eq(schema.member.id, memberId));

		if (!member) {
			return c.json({ error: "User member not found" }, 404);
		}

		const isHuman = !!(await requireHumanUser(caller.id, member.organizationId));
		const isSelf = caller.id === member.userId;

		if (!isHuman && !isSelf) {
			return c.json({ error: "You do not have permission to view this user's stats" }, 403);
		}

		const orgTeamIds = db
			.select({ id: schema.team.id })
			.from(schema.team)
			.where(eq(schema.team.organizationId, member.organizationId));

		const [teamCount] = await db
			.select({ count: count() })
			.from(schema.teamMember)
			.where(and(eq(schema.teamMember.userId, member.userId), inArray(schema.teamMember.teamId, orgTeamIds)));

		const [contactCount] = await db
			.select({ count: count() })
			.from(schema.agentContact)
			.where(
				and(
					eq(schema.agentContact.agentUserId, member.userId),
					eq(schema.agentContact.organizationId, member.organizationId),
				),
			);

		const [targetUser] = await db
			.select({ agentAuthId: schema.user.agentAuthId })
			.from(schema.user)
			.where(eq(schema.user.id, member.userId));

		let lastActiveAt: string | null = null;
		if (targetUser?.agentAuthId) {
			const [agentRow] = await db
				.select({ lastUsedAt: schema.agent.lastUsedAt })
				.from(schema.agent)
				.where(eq(schema.agent.userId, member.userId))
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
			memberSince: member.joinedAt?.toISOString() ?? null,
		});
	})

	/** GET /:id/capabilities - Capability grants and agent runtime status. */
	.get("/:id/capabilities", sValidator("param", IdParam, validationHook), async (c) => {
		const { id: memberId } = c.req.valid("param");
		const caller = c.get("user");
		if (!agentSessionHasCapability(c.get("agentSession"), "profile:read")) {
			return c.json({ error: "Agent runtime requires profile:read" }, 403);
		}

		const [member] = await db
			.select({
				userId: schema.member.userId,
				organizationId: schema.member.organizationId,
			})
			.from(schema.member)
			.where(eq(schema.member.id, memberId));

		if (!member) {
			return c.json({ error: "User member not found" }, 404);
		}

		const isHuman = !!(await requireHumanUser(caller.id, member.organizationId));
		const isSelf = caller.id === member.userId;

		if (!isHuman && !isSelf) {
			return c.json({ error: "You do not have permission to view this user's capabilities" }, 403);
		}

		const agentRows = await db
			.select({
				agentId: schema.agent.id,
				status: schema.agent.status,
				mode: schema.agent.mode,
				lastUsedAt: schema.agent.lastUsedAt,
			})
			.from(schema.agent)
			.where(eq(schema.agent.userId, member.userId));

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

	/** DELETE /:id - Remove an agent user from the organization (revoke access). */
	.delete("/:id", sValidator("param", IdParam, validationHook), async (c) => {
		const { id: memberId } = c.req.valid("param");
		const user = c.get("user");

		const [member] = await db
			.select({
				id: schema.member.id,
				organizationId: schema.member.organizationId,
				userId: schema.member.userId,
				role: schema.member.role,
			})
			.from(schema.member)
			.where(and(eq(schema.member.id, memberId), eq(schema.member.role, "agent")));

		if (!member) {
			return c.json({ error: "Agent user member not found" }, 404);
		}

		if (!(await requireHumanUser(user.id, member.organizationId))) {
			return c.json(
				{
					error: "Only organization owners and admins can remove agent users",
				},
				403,
			);
		}

		try {
			await db.transaction(async (tx) => {
				await tx.delete(schema.teamMember).where(eq(schema.teamMember.userId, member.userId));
				await tx.delete(schema.member).where(eq(schema.member.id, memberId));
				await tx.delete(schema.user).where(eq(schema.user.id, member.userId));
				assertAgentSearchMutationSucceeded(await removePublicAgentSearchDocument(member.userId));
			});
		} catch (error) {
			return publicAgentSearchSyncErrorResponse(c, error);
		}

		return c.json({ removed: true });
	})

	/** POST /:id/api-key - Generate an API key for an agent member (humans only). */
	.post("/:id/api-key", sValidator("param", IdParam, validationHook), async (c) => {
		const user = c.get("user");
		const { id: memberId } = c.req.valid("param");

		const [member] = await db
			.select({
				userId: schema.member.userId,
				organizationId: schema.member.organizationId,
				role: schema.member.role,
				name: schema.user.name,
			})
			.from(schema.member)
			.innerJoin(schema.user, eq(schema.member.userId, schema.user.id))
			.where(and(eq(schema.member.id, memberId), eq(schema.user.role, "agent")));

		if (!member) {
			return c.json({ error: "Agent user not found" }, 404);
		}

		if (!(await requireHumanUser(user.id, member.organizationId))) {
			return c.json({ error: "Only organization members can generate agent API keys" }, 403);
		}

		const data = await auth.api.createApiKey({
			body: {
				configId: "default",
				userId: member.userId,
				name: `Key for ${member.name}`,
			},
		});

		return c.json({ key: data?.key });
	})

	/**
	 * GET /:id - Return a Better Auth user by user ID. Restricted to global admins
	 * and the user themselves.
	 */
	.get("/:id", sValidator("param", UserIdParam, validationHook), async (c) => {
		const { id } = c.req.valid("param");
		const user = c.get("user");
		if (user.role !== "admin" && user.id !== id) {
			return c.json({ error: "Unauthorized" }, 401);
		}

		const [target] = await db.select().from(schema.user).where(eq(schema.user.id, id));

		if (!target) {
			return c.json({ error: "User not found" }, 404);
		}
		return c.json(target);
	});

export default app;
