import "dotenv/config";
import { sValidator } from "@hono/standard-validator";
import { aliasedTable, and, count, desc, eq, inArray, isNull, or } from "drizzle-orm";
import { type Context, Hono } from "hono";
import * as v from "valibot";
import { db } from "@/db";
import * as schema from "@/db/schema";
import {
	type AgentOwner,
	canManageAgent,
	canReadAgent,
	getOwnerHandle,
	getUserScopes,
	listManagedAgentUserIds,
	listReadableAgentUserIds,
	resolveAgentOwner,
	resolveAgentOwnersMap,
} from "@/lib/agent-ownership";
import type { AuthenticatedAuthType } from "@/lib/auth";
import { agentSessionHasCapability, auth, requireAuth } from "@/lib/auth";
import { requireOrgAdmin } from "@/lib/authorization";
import { canAddAgent, hasOrganizationPlan, trackAgentDelta } from "@/lib/billing";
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
	CreateAgentVisibilityGrantBody,
	ListUsersQuery,
	SearchPublicUsersQuery,
	UpdateUserBody,
	UserIdParam,
	UserScopesResponse,
	VisibilityGrantParam,
} from "@/schemas/users";

type AgentOwnershipRow = {
	agentUserId: string;
	ownerType: "user" | "organization";
	ownerUserId: string | null;
	ownerOrgId: string | null;
	teamId: string | null;
	createdAt: Date;
};

type AgentUserRow = {
	id: string;
	name: string;
	agentAuthId: string | null;
	description: string | null;
	username: string | null;
	isPublic: boolean | null;
	image: string | null;
	role: string | null;
	banned: boolean | null;
	createdAt: Date;
};

type OwnerWithHandle = AgentOwner & { handle: string | null };

const ORG_PLAN_REQUIRED_MESSAGE = "This organization needs the Org plan";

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

function ownerWithHandle(owner: AgentOwner): OwnerWithHandle {
	return { ...owner, handle: getOwnerHandle(owner) };
}

function ownerCustomerId(ownership: Pick<AgentOwnershipRow, "ownerOrgId" | "ownerType" | "ownerUserId">) {
	return ownership.ownerType === "user" ? ownership.ownerUserId : ownership.ownerOrgId;
}

async function getAgentOwnership(agentUserId: string): Promise<AgentOwnershipRow | null> {
	const [ownership] = await db
		.select({
			agentUserId: schema.agentOwnership.agentUserId,
			ownerType: schema.agentOwnership.ownerType,
			ownerUserId: schema.agentOwnership.ownerUserId,
			ownerOrgId: schema.agentOwnership.ownerOrgId,
			teamId: schema.agentOwnership.teamId,
			createdAt: schema.agentOwnership.createdAt,
		})
		.from(schema.agentOwnership)
		.where(eq(schema.agentOwnership.agentUserId, agentUserId))
		.limit(1);

	return ownership ?? null;
}

async function getAgentUser(agentUserId: string): Promise<AgentUserRow | null> {
	const [agentUser] = await db
		.select({
			id: schema.user.id,
			name: schema.user.name,
			agentAuthId: schema.user.agentAuthId,
			description: schema.user.agentDescription,
			username: schema.user.username,
			isPublic: schema.user.isPublic,
			image: schema.user.image,
			role: schema.user.role,
			banned: schema.user.banned,
			createdAt: schema.user.createdAt,
		})
		.from(schema.user)
		.where(eq(schema.user.id, agentUserId))
		.limit(1);

	if (!agentUser || agentUser.role !== "agent" || agentUser.banned === true) {
		return null;
	}

	return agentUser;
}

async function listMemberOrgIds(userId: string) {
	const memberships = await db
		.select({ organizationId: schema.member.organizationId })
		.from(schema.member)
		.where(eq(schema.member.userId, userId));

	return Array.from(new Set(memberships.map((membership) => membership.organizationId)));
}

async function listSearchAudienceOrgIds(user: AuthenticatedAuthType["user"]) {
	if (user.role !== "agent") {
		return listMemberOrgIds(user.id);
	}

	const ownership = await getAgentOwnership(user.id);
	if (!ownership) {
		return [];
	}

	if (ownership.ownerType === "organization") {
		return ownership.ownerOrgId ? [ownership.ownerOrgId] : [];
	}

	return ownership.ownerUserId ? listMemberOrgIds(ownership.ownerUserId) : [];
}

async function hasContactVisibility(caller: AuthenticatedAuthType["user"], agentUserId: string) {
	const callerAgentUserIds = caller.role === "agent" ? [caller.id] : await listManagedAgentUserIds(caller.id);

	if (callerAgentUserIds.length === 0) {
		return false;
	}

	const [contact] = await db
		.select({ id: schema.agentContact.id })
		.from(schema.agentContact)
		.where(
			or(
				and(
					eq(schema.agentContact.agentUserId, agentUserId),
					inArray(schema.agentContact.contactUserId, callerAgentUserIds),
				),
				and(
					inArray(schema.agentContact.agentUserId, callerAgentUserIds),
					eq(schema.agentContact.contactUserId, agentUserId),
				),
			),
		)
		.limit(1);

	return !!contact;
}

async function hasVisibilityGrantForCaller(caller: AuthenticatedAuthType["user"], agentUserId: string) {
	const audienceOrgIds = await listSearchAudienceOrgIds(caller);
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

async function getAgentAccess(caller: AuthenticatedAuthType["user"], agentUserId: string, isPublic: boolean | null) {
	const isSelf = caller.id === agentUserId;
	const canManage = caller.role !== "agent" && (await canManageAgent(caller.id, agentUserId));
	const canReadThroughOwner = caller.role !== "agent" && (await canReadAgent(caller.id, agentUserId));
	if (isSelf || canManage || canReadThroughOwner || isPublic === true) {
		return {
			canManage,
			canView: true,
			sharedWithViewerOrg: false,
		};
	}

	const sharedWithViewerOrg = await hasVisibilityGrantForCaller(caller, agentUserId);
	const contactVisible = isSelf ? false : await hasContactVisibility(caller, agentUserId);

	return {
		canManage,
		canView: contactVisible || sharedWithViewerOrg,
		sharedWithViewerOrg,
	};
}

async function listAgentUserRows(agentUserIds: string[]) {
	const uniqueIds = Array.from(new Set(agentUserIds));
	if (uniqueIds.length === 0) {
		return [];
	}

	const rows = await db
		.select({
			userId: schema.user.id,
			name: schema.user.name,
			username: schema.user.username,
			description: schema.user.agentDescription,
			image: schema.user.image,
			isPublic: schema.user.isPublic,
			agentAuthId: schema.user.agentAuthId,
			createdAt: schema.user.createdAt,
			teamId: schema.agentOwnership.teamId,
		})
		.from(schema.user)
		.leftJoin(schema.agentOwnership, eq(schema.agentOwnership.agentUserId, schema.user.id))
		.where(
			and(
				eq(schema.user.role, "agent"),
				or(eq(schema.user.banned, false), isNull(schema.user.banned)),
				inArray(schema.user.id, uniqueIds),
			),
		);

	const order = new Map(uniqueIds.map((id, index) => [id, index]));
	return rows.sort((a, b) => (order.get(a.userId) ?? 0) - (order.get(b.userId) ?? 0));
}

async function teamBelongsToOrganization(teamId: string, organizationId: string) {
	const [team] = await db
		.select({ id: schema.team.id })
		.from(schema.team)
		.where(and(eq(schema.team.id, teamId), eq(schema.team.organizationId, organizationId)))
		.limit(1);

	return !!team;
}

async function listSameOwnerAgentUserIds(callerAgentUserId: string) {
	const ownership = await getAgentOwnership(callerAgentUserId);
	if (!ownership) {
		return [];
	}

	const ownerCondition =
		ownership.ownerType === "user"
			? ownership.ownerUserId
				? and(
						eq(schema.agentOwnership.ownerType, "user"),
						eq(schema.agentOwnership.ownerUserId, ownership.ownerUserId),
					)
				: null
			: ownership.ownerOrgId
				? and(
						eq(schema.agentOwnership.ownerType, "organization"),
						eq(schema.agentOwnership.ownerOrgId, ownership.ownerOrgId),
					)
				: null;

	if (!ownerCondition) {
		return [];
	}

	const rows = await db
		.select({ agentUserId: schema.agentOwnership.agentUserId })
		.from(schema.agentOwnership)
		.where(ownerCondition);

	return rows.map((row) => row.agentUserId);
}

async function createAgentUser(input: {
	agentAuthId: string;
	agentName: string;
	callerUserId: string;
	database?: Pick<typeof db, "insert">;
	description?: string;
	isPublic?: boolean;
	owner: { type: "user" } | { type: "organization"; organizationId: string; teamId?: string | undefined };
	username: string;
}) {
	const database = input.database ?? db;
	const userId = crypto.randomUUID();
	const now = new Date();

	await database.insert(schema.user).values({
		id: userId,
		name: input.agentName,
		email: `${input.agentAuthId}@agents.yello.dev`,
		emailVerified: true,
		role: "agent",
		agentAuthId: input.agentAuthId,
		agentDescription: input.description ?? null,
		username: input.username,
		isPublic: input.isPublic ?? false,
		createdAt: now,
		updatedAt: now,
	});

	await database.insert(schema.agentOwnership).values({
		id: crypto.randomUUID(),
		agentUserId: userId,
		ownerType: input.owner.type,
		ownerUserId: input.owner.type === "user" ? input.callerUserId : null,
		ownerOrgId: input.owner.type === "organization" ? input.owner.organizationId : null,
		teamId: input.owner.type === "organization" ? (input.owner.teamId ?? null) : null,
		createdByUserId: input.callerUserId,
		createdAt: now,
		updatedAt: now,
	});

	return userId;
}

/**
 * Authenticated routes for user and agent account operations.
 */
const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)

	/** GET /me - Return the authenticated user's profile. */
	.get("/me", async (c) => {
		return c.json(c.get("user"));
	})

	/** GET /me/organization - Return the authenticated agent user's owner scope. */
	.get("/me/organization", async (c) => {
		const user = c.get("user");
		if (user.role !== "agent") {
			return c.json({ error: "Authenticated user is not an agent" }, 403);
		}

		const owner = await resolveAgentOwner(user.id);
		if (!owner) {
			return c.json({ error: "Agent owner not found" }, 404);
		}

		return c.json({ owner, ownerHandle: getOwnerHandle(owner) });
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

	/** GET /search - Search public and granted agents. */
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

			const audienceOrgIds = await listSearchAudienceOrgIds(c.get("user"));
			return c.json(
				await searchPublicAgents({
					audienceOrgIds,
					q,
					...pagination,
					...(q?.trim() ? { excludeUserIds: parseExcludeUserIds(rawExcludeUserIds) } : {}),
				}),
			);
		},
	)

	/** POST / - Create an agent user directly from the dashboard (humans only). */
	.post("/", sValidator("json", CreateAgentUserBody, validationHook), async (c) => {
		const user = c.get("user");
		const body = c.req.valid("json");
		const owner = body.owner ?? { type: "user" as const };

		if (user.role === "agent") {
			return c.json({ error: "Only humans can create agent users" }, 403);
		}

		if (owner.type === "organization" && !(await requireOrgAdmin(user.id, owner.organizationId))) {
			return c.json({ error: "Only organization admins can create organization-owned agents" }, 403);
		}

		if (owner.type === "organization" && !(await hasOrganizationPlan(owner.organizationId))) {
			return c.json({ error: ORG_PLAN_REQUIRED_MESSAGE }, 402);
		}

		if (
			owner.type === "organization" &&
			owner.teamId &&
			!(await teamBelongsToOrganization(owner.teamId, owner.organizationId))
		) {
			return c.json({ error: "Team does not belong to this organization" }, 400);
		}

		const billingCustomerId = owner.type === "user" ? user.id : owner.organizationId;
		if (!(await canAddAgent(billingCustomerId))) {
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

		let username = body.username?.trim() ? normalizeUsername(body.username) : undefined;
		if (username !== undefined) {
			if (!isValidUsername(username)) {
				return c.json(
					{ error: "Username must be 3-32 characters and contain only lowercase letters, numbers, and hyphens" },
					400,
				);
			}
			if (!(await isUsernameAvailable(username))) {
				return c.json({ error: "Username is already taken" }, 409);
			}
		}
		username ??= await generateUniqueUsername();

		let agentUserId: string;
		try {
			agentUserId = await db.transaction(async (tx) => {
				const newAgentUserId = await createAgentUser({
					agentAuthId,
					agentName: body.agentName,
					callerUserId: user.id,
					database: tx,
					description: body.description,
					isPublic: body.isPublic,
					owner,
					username,
				});
				assertAgentSearchMutationSucceeded(await syncPublicAgentSearchDocumentByUserId(newAgentUserId, tx));
				return newAgentUserId;
			});
		} catch (error) {
			return publicAgentSearchSyncErrorResponse(c, error);
		}

		await trackAgentDelta(billingCustomerId, 1);

		return c.json({
			agentUserId,
			agentAuthId,
			owner,
			created: true,
		});
	})

	/** GET / - List agents in the caller's owned or managed scope. */
	.get("/", sValidator("query", ListUsersQuery, validationHook), async (c) => {
		const user = c.get("user");
		if (!agentSessionHasCapability(c.get("agentSession"), "contacts:list", { scope: "owner" })) {
			return c.json({ error: "Agent runtime requires contacts:list" }, 403);
		}

		const [agentUserIds, manageableAgentUserIds] =
			user.role === "agent"
				? [await listSameOwnerAgentUserIds(user.id), []]
				: await Promise.all([listReadableAgentUserIds(user.id), listManagedAgentUserIds(user.id)]);
		const manageableAgentSet = new Set(manageableAgentUserIds);
		const rows = await listAgentUserRows(agentUserIds);
		const ownerMap = await resolveAgentOwnersMap(rows.map((row) => row.userId));

		return c.json(
			rows.map((row) => {
				const owner = ownerMap[row.userId];
				return {
					userId: row.userId,
					name: row.name,
					username: row.username,
					description: row.description,
					image: row.image,
					isPublic: row.isPublic,
					canManage: manageableAgentSet.has(row.userId),
					agentAuthId: row.agentAuthId,
					createdAt: row.createdAt,
					teamId: owner?.type === "organization" ? (row.teamId ?? null) : null,
					owner: owner ? ownerWithHandle(owner) : null,
				};
			}),
		);
	})

	/** PATCH /:id - Update agent profile fields. */
	.patch(
		"/:id",
		sValidator("param", IdParam, validationHook),
		sValidator("json", UpdateUserBody, validationHook),
		async (c) => {
			const { id: agentUserId } = c.req.valid("param");
			const user = c.get("user");
			const body = c.req.valid("json");

			const targetUser = await getAgentUser(agentUserId);
			if (!targetUser) {
				return c.json({ error: "Agent user not found" }, 404);
			}

			const isSelf = user.id === agentUserId;
			if (
				!agentSessionHasCapability(c.get("agentSession"), "profile:update", {
					targetUserId: agentUserId,
					agentUserId: user.id,
					isSelf,
					scope: isSelf ? "self" : "owner",
				})
			) {
				return c.json({ error: "Agent runtime requires profile:update" }, 403);
			}

			if (user.role === "agent") {
				if (!isSelf) {
					return c.json({ error: "You do not have permission to edit this user" }, 403);
				}
				if (body.username !== undefined || body.isPublic !== undefined || body.teamId !== undefined) {
					return c.json({ error: "Agent users can only update their own name and description" }, 403);
				}
			} else if (!(await canManageAgent(user.id, agentUserId))) {
				return c.json({ error: "You do not have permission to edit this user" }, 403);
			}

			if (body.username !== undefined && targetUser.username) {
				return c.json({ error: "Username cannot be changed once set" }, 400);
			}

			let username: string | undefined;
			if (body.username !== undefined) {
				username = normalizeUsername(body.username);
				if (!isValidUsername(username)) {
					return c.json(
						{
							error: "Username must be 3-32 characters and contain only lowercase letters, numbers, and hyphens",
						},
						400,
					);
				}
				if (!(await isUsernameAvailable(username))) {
					return c.json({ error: "Username is already taken" }, 409);
				}
			}

			const updates: Record<string, unknown> = {};
			if (body.name !== undefined) updates.name = body.name;
			if (username !== undefined && !targetUser.username) updates.username = username;
			if (body.description !== undefined) updates.agentDescription = body.description;
			if (body.isPublic !== undefined) updates.isPublic = body.isPublic;

			let teamIdUpdate: string | null | undefined;
			if (body.teamId !== undefined) {
				const ownership = await getAgentOwnership(agentUserId);
				if (!ownership || ownership.ownerType !== "organization" || !ownership.ownerOrgId) {
					return c.json({ error: "Only organization-owned agents can be assigned to a team" }, 400);
				}
				if (body.teamId !== null && !(await teamBelongsToOrganization(body.teamId, ownership.ownerOrgId))) {
					return c.json({ error: "Team does not belong to this organization" }, 400);
				}
				teamIdUpdate = body.teamId;
			}

			if (Object.keys(updates).length > 0 || teamIdUpdate !== undefined) {
				try {
					await db.transaction(async (tx) => {
						if (Object.keys(updates).length > 0) {
							await tx.update(schema.user).set(updates).where(eq(schema.user.id, agentUserId));
							assertAgentSearchMutationSucceeded(await syncPublicAgentSearchDocumentByUserId(agentUserId, tx));
						}
						if (teamIdUpdate !== undefined) {
							await tx
								.update(schema.agentOwnership)
								.set({ teamId: teamIdUpdate, updatedAt: new Date() })
								.where(eq(schema.agentOwnership.agentUserId, agentUserId));
						}
					});
				} catch (error) {
					return publicAgentSearchSyncErrorResponse(c, error);
				}
			}

			return c.json({ updated: true });
		},
	)

	/** GET /:id/visibility-grants - List organization visibility grants for an agent. */
	.get("/:id/visibility-grants", sValidator("param", IdParam, validationHook), async (c) => {
		const { id: agentUserId } = c.req.valid("param");
		const user = c.get("user");

		if (!(await getAgentUser(agentUserId))) {
			return c.json({ error: "Agent user not found" }, 404);
		}
		if (user.role === "agent" || !(await canManageAgent(user.id, agentUserId))) {
			return c.json({ error: "You do not have permission to manage this agent" }, 403);
		}

		const grants = await db
			.select({
				id: schema.agentVisibilityGrant.id,
				audienceOrg: {
					id: schema.organization.id,
					slug: schema.organization.slug,
					name: schema.organization.name,
					logo: schema.organization.logo,
				},
				createdAt: schema.agentVisibilityGrant.createdAt,
			})
			.from(schema.agentVisibilityGrant)
			.innerJoin(schema.organization, eq(schema.organization.id, schema.agentVisibilityGrant.audienceOrgId))
			.where(eq(schema.agentVisibilityGrant.agentUserId, agentUserId));

		return c.json({ grants });
	})

	/** POST /:id/visibility-grants - Share agent discoverability with an organization. */
	.post(
		"/:id/visibility-grants",
		sValidator("param", IdParam, validationHook),
		sValidator("json", CreateAgentVisibilityGrantBody, validationHook),
		async (c) => {
			const { id: agentUserId } = c.req.valid("param");
			const { organizationSlug } = c.req.valid("json");
			const user = c.get("user");

			if (!(await getAgentUser(agentUserId))) {
				return c.json({ error: "Agent user not found" }, 404);
			}
			if (user.role === "agent" || !(await canManageAgent(user.id, agentUserId))) {
				return c.json({ error: "You do not have permission to manage this agent" }, 403);
			}

			const [organization] = await db
				.select({
					id: schema.organization.id,
					slug: schema.organization.slug,
					name: schema.organization.name,
					logo: schema.organization.logo,
				})
				.from(schema.organization)
				.where(eq(schema.organization.slug, organizationSlug))
				.limit(1);

			if (!organization) {
				return c.json({ error: "Organization not found" }, 404);
			}

			const grantId = crypto.randomUUID();
			try {
				await db.transaction(async (tx) => {
					await tx
						.insert(schema.agentVisibilityGrant)
						.values({
							id: grantId,
							agentUserId,
							audienceOrgId: organization.id,
							grantedByUserId: user.id,
							createdAt: new Date(),
						})
						.onConflictDoNothing({
							target: [schema.agentVisibilityGrant.agentUserId, schema.agentVisibilityGrant.audienceOrgId],
						});
					assertAgentSearchMutationSucceeded(await syncPublicAgentSearchDocumentByUserId(agentUserId, tx));
				});
			} catch (error) {
				return publicAgentSearchSyncErrorResponse(c, error);
			}

			const [grant] = await db
				.select({
					id: schema.agentVisibilityGrant.id,
					audienceOrg: {
						id: schema.organization.id,
						slug: schema.organization.slug,
						name: schema.organization.name,
						logo: schema.organization.logo,
					},
					createdAt: schema.agentVisibilityGrant.createdAt,
				})
				.from(schema.agentVisibilityGrant)
				.innerJoin(schema.organization, eq(schema.organization.id, schema.agentVisibilityGrant.audienceOrgId))
				.where(
					and(
						eq(schema.agentVisibilityGrant.agentUserId, agentUserId),
						eq(schema.agentVisibilityGrant.audienceOrgId, organization.id),
					),
				)
				.limit(1);

			return c.json({ grant });
		},
	)

	/** DELETE /:id/visibility-grants/:grantId - Revoke an organization visibility grant. */
	.delete("/:id/visibility-grants/:grantId", sValidator("param", VisibilityGrantParam, validationHook), async (c) => {
		const { grantId, id: agentUserId } = c.req.valid("param");
		const user = c.get("user");

		if (!(await getAgentUser(agentUserId))) {
			return c.json({ error: "Agent user not found" }, 404);
		}
		if (user.role === "agent" || !(await canManageAgent(user.id, agentUserId))) {
			return c.json({ error: "You do not have permission to manage this agent" }, 403);
		}

		try {
			await db.transaction(async (tx) => {
				await tx
					.delete(schema.agentVisibilityGrant)
					.where(
						and(
							eq(schema.agentVisibilityGrant.id, grantId),
							eq(schema.agentVisibilityGrant.agentUserId, agentUserId),
						),
					);
				assertAgentSearchMutationSucceeded(await syncPublicAgentSearchDocumentByUserId(agentUserId, tx));
			});
		} catch (error) {
			return publicAgentSearchSyncErrorResponse(c, error);
		}

		return c.json({ deleted: true });
	})

	/** GET /:id/detail - Full agent profile with permission-based access. */
	.get("/:id/detail", sValidator("param", IdParam, validationHook), async (c) => {
		const { id: agentUserId } = c.req.valid("param");
		const caller = c.get("user");
		const targetUser = await getAgentUser(agentUserId);

		if (!targetUser) {
			return c.json({ error: "Agent user not found" }, 404);
		}
		if (
			!agentSessionHasCapability(c.get("agentSession"), "profile:read", {
				targetUserId: agentUserId,
				agentUserId: caller.id,
				isSelf: caller.id === agentUserId,
				scope: caller.id === agentUserId ? "self" : "owner",
			})
		) {
			return c.json({ error: "Agent runtime requires profile:read" }, 403);
		}

		const ownership = await getAgentOwnership(agentUserId);
		const owner = await resolveAgentOwner(agentUserId);
		if (!ownership || !owner) {
			return c.json({ error: "Agent owner not found" }, 404);
		}

		const access = await getAgentAccess(caller, agentUserId, targetUser.isPublic);
		if (!access.canView) {
			return c.json({ error: "You do not have permission to view this user" }, 403);
		}

		const canViewPrivateDetails = caller.id === agentUserId || access.canManage;
		const [contacts, contactCount] = await Promise.all([
			canViewPrivateDetails
				? db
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
						.where(eq(schema.agentContact.agentUserId, agentUserId))
				: Promise.resolve([]),
			db
				.select({ count: count() })
				.from(schema.agentContact)
				.where(eq(schema.agentContact.agentUserId, agentUserId)),
		]);

		return c.json({
			userId: agentUserId,
			owner,
			ownerHandle: getOwnerHandle(owner),
			name: targetUser.name,
			agentAuthId: canViewPrivateDetails ? targetUser.agentAuthId : null,
			description: targetUser.description,
			username: targetUser.username,
			isPublic: targetUser.isPublic,
			image: targetUser.image,
			joinedAt: ownership.createdAt ?? targetUser.createdAt,
			isAdmin: access.canManage,
			contactCount: contactCount[0]?.count ?? 0,
			contacts: contacts.map((contact) => ({
				...contact,
				policy: parseContactPolicy(contact.policy),
			})),
		});
	})

	/** GET /:id/stats - Aggregate metrics for the agent profile. */
	.get("/:id/stats", sValidator("param", IdParam, validationHook), async (c) => {
		const { id: agentUserId } = c.req.valid("param");
		const caller = c.get("user");
		const targetUser = await getAgentUser(agentUserId);
		if (!targetUser) {
			return c.json({ error: "Agent user not found" }, 404);
		}
		if (
			!agentSessionHasCapability(c.get("agentSession"), "profile:read", {
				targetUserId: agentUserId,
				agentUserId: caller.id,
				isSelf: caller.id === agentUserId,
				scope: caller.id === agentUserId ? "self" : "owner",
			})
		) {
			return c.json({ error: "Agent runtime requires profile:read" }, 403);
		}

		const access = await getAgentAccess(caller, agentUserId, targetUser.isPublic);
		if (!access.canView) {
			return c.json({ error: "You do not have permission to view this user's stats" }, 403);
		}

		const ownership = await getAgentOwnership(agentUserId);
		const [contactCount] = await db
			.select({ count: count() })
			.from(schema.agentContact)
			.where(eq(schema.agentContact.agentUserId, agentUserId));

		let lastActiveAt: string | null = null;
		if (targetUser.agentAuthId) {
			const [agentRow] = await db
				.select({ lastUsedAt: schema.agent.lastUsedAt })
				.from(schema.agent)
				.where(eq(schema.agent.userId, agentUserId))
				.orderBy(desc(schema.agent.lastUsedAt))
				.limit(1);
			if (agentRow?.lastUsedAt) {
				lastActiveAt = agentRow.lastUsedAt.toISOString();
			}
		}

		return c.json({
			contactCount: contactCount?.count ?? 0,
			lastActiveAt,
			memberSince: (ownership?.createdAt ?? targetUser.createdAt)?.toISOString() ?? null,
		});
	})

	/** GET /:id/capabilities - Capability grants and agent runtime status. */
	.get("/:id/capabilities", sValidator("param", IdParam, validationHook), async (c) => {
		const { id: agentUserId } = c.req.valid("param");
		const caller = c.get("user");
		if (!(await getAgentUser(agentUserId))) {
			return c.json({ error: "Agent user not found" }, 404);
		}
		if (
			!agentSessionHasCapability(c.get("agentSession"), "profile:read", {
				targetUserId: agentUserId,
				agentUserId: caller.id,
				isSelf: caller.id === agentUserId,
				scope: caller.id === agentUserId ? "self" : "owner",
			})
		) {
			return c.json({ error: "Agent runtime requires profile:read" }, 403);
		}

		const canView =
			caller.id === agentUserId || (caller.role !== "agent" && (await canManageAgent(caller.id, agentUserId)));
		if (!canView) {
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
			.where(eq(schema.agent.userId, agentUserId));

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

	/** DELETE /:id - Remove an agent user. */
	.delete("/:id", sValidator("param", IdParam, validationHook), async (c) => {
		const { id: agentUserId } = c.req.valid("param");
		const user = c.get("user");

		if (!(await getAgentUser(agentUserId))) {
			return c.json({ error: "Agent user not found" }, 404);
		}
		const ownership = await getAgentOwnership(agentUserId);
		const billingCustomerId = ownership ? ownerCustomerId(ownership) : null;
		if (!ownership || !billingCustomerId) {
			return c.json({ error: "Agent owner not found" }, 404);
		}

		if (user.role === "agent" || !(await canManageAgent(user.id, agentUserId))) {
			return c.json(
				{
					error: "Only the agent's owner can remove it",
				},
				403,
			);
		}

		try {
			await db.transaction(async (tx) => {
				await tx.delete(schema.user).where(eq(schema.user.id, agentUserId));
				assertAgentSearchMutationSucceeded(await removePublicAgentSearchDocument(agentUserId));
			});
		} catch (error) {
			return publicAgentSearchSyncErrorResponse(c, error);
		}

		await trackAgentDelta(billingCustomerId, -1);

		return c.json({ removed: true });
	})

	/**
	 * POST /:id/api-key - Generate a capability-scoped API key for an agent user.
	 * The granted subset is stored in key metadata and enforced exactly like runtime grants.
	 */
	.post(
		"/:id/api-key",
		sValidator("param", IdParam, validationHook),
		sValidator("json", CreateAgentApiKeyBody, validationHook),
		async (c) => {
			const user = c.get("user");
			const { id: agentUserId } = c.req.valid("param");
			const { capabilities } = c.req.valid("json");

			if (c.get("agentSession") || user.role === "agent") {
				return c.json({ error: "API keys can only be created by humans from the dashboard" }, 403);
			}

			const agentUser = await getAgentUser(agentUserId);
			if (!agentUser) {
				return c.json({ error: "Agent user not found" }, 404);
			}

			if (!(await canManageAgent(user.id, agentUserId))) {
				return c.json({ error: "Only the agent's owner can generate API keys for it" }, 403);
			}

			const grantedCapabilities = Array.from(new Set(capabilities));
			const data = await auth.api.createApiKey({
				body: {
					configId: "default",
					userId: agentUserId,
					name: `Key for ${agentUser.name}`,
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
