import "dotenv/config";
import { sValidator } from "@hono/standard-validator";
import { aliasedTable, and, count, desc, eq, inArray, or } from "drizzle-orm";
import { type Context, Hono } from "hono";
import * as v from "valibot";
import { db } from "@/db";
import * as schema from "@/db/schema";
import { getUserScopes } from "@/lib/agent-ownership";
import {
	listContactUserIdsForAgent,
	listContactUserIdsForOrganizationAgents,
	listVisibleOrganizationAgents,
} from "@/lib/agent-visibility";
import type { AuthenticatedAuthType } from "@/lib/auth";
import { agentSessionHasCapability, auth, enrollAgentInOrg, requireAuth } from "@/lib/auth";
import { requireHumanUser } from "@/lib/authorization";
import { canAddAgent, trackAgentDelta } from "@/lib/billing";
import { parseContactPolicy } from "@/lib/contact-policy";
import { parsePaginationParams } from "@/lib/pagination";
import { rateLimit } from "@/lib/rate-limit";
import {
	AgentSearchMutationError,
	assertAgentSearchMutationSucceeded,
	removePublicAgentSearchDocument,
	searchPublicAgents,
	syncPublicAgentSearchDocumentByUserId,
} from "@/lib/search";
import { generateUniqueUsername, isUsernameAvailable, isValidUsername, normalizeUsername } from "@/lib/username";
import { validationHook } from "@/lib/validators";
import { IdParam } from "@/schemas/common";
import {
	CreateAgentApiKeyBody,
	CreateAgentUserBody,
	ListUsersQuery,
	SearchPublicUsersQuery,
	UpdateUserBody,
	UserIdParam,
	UserScopesResponse,
} from "@/schemas/users";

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

async function listSearchVisiblePrivateAgentUserIds(userId: string, role: string | null | undefined) {
	if (role === "agent") {
		return listContactUserIdsForAgent(userId);
	}

	const memberships = await db
		.select({ organizationId: schema.member.organizationId })
		.from(schema.member)
		.where(eq(schema.member.userId, userId));

	const contactIds = await Promise.all(
		memberships.map((membership) => listContactUserIdsForOrganizationAgents(membership.organizationId)),
	);
	return Array.from(new Set(contactIds.flat().filter((contactId) => contactId !== userId)));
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

	/** GET /me/organization - Return the authenticated agent user's organization. */
	.get("/me/organization", async (c) => {
		const user = c.get("user");
		if (user.role !== "agent") {
			return c.json({ error: "Authenticated user is not an agent" }, 403);
		}

		const [membership] = await db
			.select({
				id: schema.organization.id,
				name: schema.organization.name,
				slug: schema.organization.slug,
			})
			.from(schema.member)
			.innerJoin(schema.organization, eq(schema.organization.id, schema.member.organizationId))
			.where(and(eq(schema.member.userId, user.id), eq(schema.member.role, "agent")))
			.limit(1);

		if (!membership) {
			return c.json({ error: "Agent owner not found" }, 404);
		}

		return c.json(membership);
	})

	/** GET /me/scopes - Return scopes visible to the authenticated human user. */
	.get("/me/scopes", async (c) => {
		const user = c.get("user");
		if (user.role === "agent") {
			return c.json({ error: "Authenticated user is an agent" }, 403);
		}

		return c.json(v.parse(UserScopesResponse, { scopes: await getUserScopes(user.id) }));
	})

	/** GET /generate-username - Return a unique username suggestion. */
	.get("/generate-username", async (c) => {
		const username = await generateUniqueUsername();
		return c.json({ username });
	})

	/** GET /search - Search public users across organizations. */
	.get(
		"/search",
		rateLimit({ name: "agent-search", limit: 60, windowSeconds: 60 }),
		sValidator("query", SearchPublicUsersQuery, validationHook),
		async (c) => {
			const { excludeUserIds: rawExcludeUserIds, q } = c.req.valid("query");
			const pagination = parsePaginationParams(c);
			if (!agentSessionHasCapability(c.get("agentSession"), "contacts:list", { scope: "public" })) {
				return c.json({ error: "Agent runtime requires contacts:list" }, 403);
			}
			if (q?.trim() && pagination.page > 1) {
				return c.json({ error: "Text search uses excludeUserIds for pagination instead of page numbers" }, 400);
			}
			const user = c.get("user");
			const visiblePrivateAgentUserIds = await listSearchVisiblePrivateAgentUserIds(user.id, user.role);

			return c.json(
				await searchPublicAgents({
					q,
					...pagination,
					...(q?.trim() ? { excludeUserIds: parseExcludeUserIds(rawExcludeUserIds) } : {}),
					...(visiblePrivateAgentUserIds.length > 0 ? { visiblePrivateAgentUserIds } : {}),
				}),
			);
		},
	)

	/** POST / - Create an agent user directly from the dashboard (humans only). */
	.post("/", sValidator("json", CreateAgentUserBody, validationHook), async (c) => {
		const user = c.get("user");
		const body = c.req.valid("json");

		if (!(await requireHumanUser(user.id, body.organizationId))) {
			return c.json({ error: "Only humans can create agent users" }, 403);
		}

		// Plan gate: block when the account is at its agent limit (fails open if billing is off/down).
		if (!(await canAddAgent(body.organizationId))) {
			return c.json({ error: "Agent limit reached for your plan. Upgrade to add more agents." }, 402);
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
			body.username = normalizeUsername(body.username);
			if (!isValidUsername(body.username)) {
				return c.json(
					{ error: "Username must be 3-32 characters and contain only lowercase letters, numbers, and hyphens" },
					400,
				);
			}
			if (!(await isUsernameAvailable(body.username))) {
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
					},
					tx,
				);
				assertAgentSearchMutationSucceeded(await syncPublicAgentSearchDocumentByUserId(newAgentUserId, tx));
				return newAgentUserId;
			});
		} catch (error) {
			return publicAgentSearchSyncErrorResponse(c, error);
		}

		// Keep the Autumn `agents` balance in sync (best effort; never blocks creation).
		await trackAgentDelta(body.organizationId, 1);

		return c.json({
			agentUserId,
			agentAuthId,
			organizationId: body.organizationId,
			created: true,
		});
	})

	/**
	 * GET / - List org agents. Humans see all org agents; agent users see public/contact-visible agents.
	 */
	.get("/", sValidator("query", ListUsersQuery, validationHook), async (c) => {
		const { organizationId: orgId } = c.req.valid("query");
		const user = c.get("user");
		if (
			!agentSessionHasCapability(c.get("agentSession"), "contacts:list", {
				organizationId: orgId,
				scope: "organization",
			})
		) {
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

		const visiblePrivateAgentUserIds = isHuman ? [] : await listContactUserIdsForAgent(user.id);
		const users = await listVisibleOrganizationAgents({
			organizationId: orgId,
			includePrivate: isHuman,
			visiblePrivateAgentUserIds,
		});

		return c.json(users);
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
			if (
				!agentSessionHasCapability(c.get("agentSession"), "profile:update", {
					organizationId: member.organizationId,
					targetUserId: member.userId,
					agentUserId: user.id,
					isSelf: user.id === member.userId,
					scope: user.id === member.userId ? "self" : "organization",
				})
			) {
				return c.json({ error: "Agent runtime requires profile:update" }, 403);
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
				body.username = normalizeUsername(body.username);
				if (!isValidUsername(body.username)) {
					return c.json(
						{
							error: "Username must be 3-32 characters and contain only lowercase letters, numbers, and hyphens",
						},
						400,
					);
				}
				const [taken] = await db
					.select({ id: schema.user.id })
					.from(schema.user)
					.where(eq(schema.user.username, body.username));
				const [takenOrg] = await db
					.select({ id: schema.organization.id })
					.from(schema.organization)
					.where(eq(schema.organization.slug, body.username));
				if ((taken && taken.id !== member.userId) || takenOrg) {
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

	/** GET /:id/detail - Full org user profile with permission-based access. */
	.get("/:id/detail", sValidator("param", IdParam, validationHook), async (c) => {
		const { id: memberId } = c.req.valid("param");
		const caller = c.get("user");
		const [member] = await db
			.select({
				memberId: schema.member.id,
				organizationId: schema.member.organizationId,
				userId: schema.member.userId,
				role: schema.member.role,
				joinedAt: schema.member.createdAt,
			})
			.from(schema.member)
			.where(or(eq(schema.member.id, memberId), eq(schema.member.userId, memberId)));

		if (!member) {
			return c.json({ error: "User member not found" }, 404);
		}
		if (
			!agentSessionHasCapability(c.get("agentSession"), "profile:read", {
				organizationId: member.organizationId,
				targetUserId: member.userId,
				agentUserId: caller.id,
				isSelf: caller.id === member.userId,
				scope: caller.id === member.userId ? "self" : "organization",
			})
		) {
			return c.json({ error: "Agent runtime requires profile:read" }, 403);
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
			.select({ name: schema.organization.name, slug: schema.organization.slug })
			.from(schema.organization)
			.where(eq(schema.organization.id, member.organizationId));

		return c.json({
			memberId: member.memberId,
			userId: member.userId,
			organizationId: member.organizationId,
			organizationName: orgRow?.name ?? "",
			organizationSlug: orgRow?.slug ?? null,
			name: targetUser.name,
			role: member.role,
			agentAuthId: targetUser.agentAuthId,
			description: targetUser.description,
			username: targetUser.username,
			isPublic: targetUser.isPublic,
			image: targetUser.image,
			joinedAt: member.joinedAt,
			isAdmin: isOrgHuman,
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
		if (
			!agentSessionHasCapability(c.get("agentSession"), "profile:read", {
				organizationId: member.organizationId,
				targetUserId: member.userId,
				agentUserId: caller.id,
				isSelf: caller.id === member.userId,
				scope: caller.id === member.userId ? "self" : "organization",
			})
		) {
			return c.json({ error: "Agent runtime requires profile:read" }, 403);
		}

		const isHuman = !!(await requireHumanUser(caller.id, member.organizationId));
		const isSelf = caller.id === member.userId;

		if (!isHuman && !isSelf) {
			return c.json({ error: "You do not have permission to view this user's stats" }, 403);
		}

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
			contactCount: contactCount?.count ?? 0,
			lastActiveAt,
			memberSince: member.joinedAt?.toISOString() ?? null,
		});
	})

	/** GET /:id/capabilities - Capability grants and agent runtime status. */
	.get("/:id/capabilities", sValidator("param", IdParam, validationHook), async (c) => {
		const { id: memberId } = c.req.valid("param");
		const caller = c.get("user");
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
		if (
			!agentSessionHasCapability(c.get("agentSession"), "profile:read", {
				organizationId: member.organizationId,
				targetUserId: member.userId,
				agentUserId: caller.id,
				isSelf: caller.id === member.userId,
				scope: caller.id === member.userId ? "self" : "organization",
			})
		) {
			return c.json({ error: "Agent runtime requires profile:read" }, 403);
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
					error: "Only the agent's owner can remove it",
				},
				403,
			);
		}

		try {
			await db.transaction(async (tx) => {
				await tx.delete(schema.member).where(eq(schema.member.id, memberId));
				await tx.delete(schema.user).where(eq(schema.user.id, member.userId));
				assertAgentSearchMutationSucceeded(await removePublicAgentSearchDocument(member.userId));
			});
		} catch (error) {
			return publicAgentSearchSyncErrorResponse(c, error);
		}

		// Release the agent's slot from the Autumn `agents` balance (best effort).
		await trackAgentDelta(member.organizationId, -1);

		return c.json({ removed: true });
	})

	/**
	 * POST /:id/api-key - Generate a capability-scoped API key for an agent member (humans only).
	 * The granted subset is stored in key metadata and enforced exactly like runtime grants.
	 */
	.post(
		"/:id/api-key",
		sValidator("param", IdParam, validationHook),
		sValidator("json", CreateAgentApiKeyBody, validationHook),
		async (c) => {
			const user = c.get("user");
			const { id: memberId } = c.req.valid("param");
			const { capabilities } = c.req.valid("json");

			if (c.get("agentSession")) {
				return c.json({ error: "API keys can only be created by humans from the dashboard" }, 403);
			}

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
				return c.json({ error: "Only the agent's owner can generate API keys for it" }, 403);
			}

			const grantedCapabilities = Array.from(new Set(capabilities));
			const data = await auth.api.createApiKey({
				body: {
					configId: "default",
					userId: member.userId,
					name: `Key for ${member.name}`,
					rateLimitEnabled: false,
					metadata: { capabilities: grantedCapabilities },
				},
			});

			return c.json({ key: data?.key, capabilities: grantedCapabilities });
		},
	)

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
