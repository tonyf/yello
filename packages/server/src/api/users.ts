import "dotenv/config";
import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { getAgentViewerAccess } from "@server/lib/agents/agent-access";
import {
	type AgentOwnershipRow,
	canManageAgent,
	getAgentOwnership,
	getOwnerHandle,
	getUserScopes,
	resolveAgentOwner,
	resolveAgentOwnerFromRow,
} from "@server/lib/agents/agent-ownership";
import { getAgentStats } from "@server/lib/agents/agent-stats";
import { getAgentUser, getUserById } from "@server/lib/agents/agent-users";
import {
	generateUniqueUsername,
	isHandleRegistryConflict,
	isUsernameAvailable,
	isValidUsername,
	normalizeUsername,
} from "@server/lib/agents/username";
import { agentSessionHasCapability, auth } from "@server/lib/auth/auth";
import { requireOrgAdmin } from "@server/lib/auth/authorization";
import { isYelloAgentCapability } from "@server/lib/auth/capabilities";
import { hasOrganizationPlan, lockAndCheckAgentCreationQuota } from "@server/lib/billing";
import { parseContactPolicy } from "@server/lib/contacts/contact-policy";
import { deleteAgentAfterRelationshipMutations } from "@server/lib/contacts/contact-relationships";
import { authedApp } from "@server/lib/platform/hono";
import { validationHook } from "@server/lib/platform/validators";
import { IdParam, openApiErrorResponses, openApiJsonResponse } from "@server/schemas/common";
import {
	CreateAgentApiKeyBody,
	CreateAgentUserBody,
	CreateAgentVisibilityGrantBody,
	CreatedAgentApiKeyResponse,
	CreatedAgentUserResponse,
	DeletedUserResponse,
	DeletedVisibilityGrantResponse,
	GeneratedUsernameResponse,
	UpdatedUserResponse,
	UpdateUserBody,
	UserCapabilitiesResponse,
	UserDetailResponse,
	UserOwnerResponse,
	UserResponse,
	UserScopesResponse,
	UserScopesResponseEnvelope,
	VisibilityGrantParam,
	VisibilityGrantResponse,
	VisibilityGrantsResponse,
} from "@server/schemas/users";
import { aliasedTable, and, eq, inArray } from "drizzle-orm";
import { describeRoute, validator as sValidator } from "hono-openapi";
import * as v from "valibot";

const ORG_PLAN_REQUIRED_MESSAGE = "This organization needs the Org plan";

function ownerCustomerId(ownership: Pick<AgentOwnershipRow, "ownerOrgId" | "ownerType" | "ownerUserId">) {
	return ownership.ownerType === "user" ? ownership.ownerUserId : ownership.ownerOrgId;
}

async function teamBelongsToOrganization(teamId: string, organizationId: string) {
	const [team] = await db
		.select({ id: schema.team.id })
		.from(schema.team)
		.where(and(eq(schema.team.id, teamId), eq(schema.team.organizationId, organizationId)))
		.limit(1);

	return !!team;
}

async function createAgentUser(input: {
	agentAuthId: string;
	agentName: string;
	callerUserId: string;
	database?: Pick<typeof db, "insert">;
	description?: string;
	internalDescription?: string;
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
		agentInternalDescription: input.internalDescription ?? null,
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
const app = authedApp()

	/** GET /me - Return the authenticated user's profile. */
	.get(
		"/me",
		describeRoute({
			description: "Return the authenticated user's Better Auth profile.",
			security: [{ bearerAuth: [] }],
			responses: { "200": openApiJsonResponse("Authenticated user", UserResponse), ...openApiErrorResponses([401]) },
		}),
		async (c) => {
			const { agentInternalDescription: _agentInternalDescription, ...user } = c.get("user");
			return c.json(user);
		},
	)

	/** GET /me/owner - Return the authenticated agent user's owner scope. */
	.get(
		"/me/owner",
		describeRoute({
			description: "Return the authenticated agent user's owner scope.",
			security: [{ bearerAuth: [] }],
			responses: {
				"200": openApiJsonResponse("Agent owner scope", UserOwnerResponse),
				...openApiErrorResponses([401, 403, 404]),
			},
		}),
		async (c) => {
			const user = c.get("user");
			if (user.role !== "agent") {
				return c.json({ error: "Authenticated user is not an agent" }, 403);
			}

			const owner = await resolveAgentOwner(user.id);
			if (!owner) {
				return c.json({ error: "Agent owner not found" }, 404);
			}

			return c.json({ owner, ownerHandle: getOwnerHandle(owner) });
		},
	)

	/** GET /me/scopes - Return scopes visible to the authenticated human user. */
	.get(
		"/me/scopes",
		describeRoute({
			description: "Return scopes visible to the authenticated human user.",
			security: [{ bearerAuth: [] }],
			responses: {
				"200": openApiJsonResponse("User scopes", UserScopesResponseEnvelope),
				...openApiErrorResponses([401, 403]),
			},
		}),
		async (c) => {
			const user = c.get("user");
			if (user.role === "agent") {
				return c.json({ error: "Authenticated user is an agent" }, 403);
			}

			return c.json(v.parse(UserScopesResponse, { scopes: await getUserScopes(user.id) }));
		},
	)

	/** GET /generate-username - Return a unique username suggestion. */
	.get(
		"/generate-username",
		describeRoute({
			description: "Return a unique username suggestion.",
			security: [{ bearerAuth: [] }],
			responses: {
				"200": openApiJsonResponse("Username suggestion", GeneratedUsernameResponse),
				...openApiErrorResponses([401]),
			},
		}),
		async (c) => {
			const username = await generateUniqueUsername();
			return c.json({ username });
		},
	)

	/** POST / - Create an agent user directly from the dashboard (humans only). */
	.post(
		"/",
		describeRoute({
			description: "Create an agent user directly from the dashboard.",
			security: [{ bearerAuth: [] }],
			responses: {
				"200": openApiJsonResponse("Agent user created", CreatedAgentUserResponse),
				...openApiErrorResponses([400, 401, 402, 403, 409]),
			},
		}),
		sValidator("json", CreateAgentUserBody, validationHook),
		async (c) => {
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
			username ??= await generateUniqueUsername();

			let creation: { allowed: false } | { allowed: true; agentUserId: string };
			try {
				creation = await db.transaction(async (tx) => {
					const quotaOwner =
						owner.type === "user"
							? ({ type: "user", userId: user.id } as const)
							: ({ type: "organization", organizationId: owner.organizationId } as const);
					if (!(await lockAndCheckAgentCreationQuota(quotaOwner, tx))) return { allowed: false } as const;
					const newAgentUserId = await createAgentUser({
						agentAuthId,
						agentName: body.agentName,
						callerUserId: user.id,
						database: tx,
						description: body.description,
						internalDescription: body.internalDescription,
						isPublic: body.isPublic,
						owner,
						username,
					});
					return { allowed: true, agentUserId: newAgentUserId } as const;
				});
			} catch (error) {
				if (isHandleRegistryConflict(error)) {
					return c.json({ error: "Username is already taken" }, 409);
				}
				throw error;
			}
			if (!creation.allowed) {
				return c.json({ error: "Agent limit reached for your plan. Upgrade to add more agents." }, 402);
			}

			return c.json({
				agentUserId: creation.agentUserId,
				agentAuthId,
				owner,
				created: true,
			});
		},
	)

	/** PATCH /:id - Update agent profile fields. */
	.patch(
		"/:id",
		describeRoute({
			description: "Update mutable profile fields for an agent user.",
			security: [{ bearerAuth: [] }],
			responses: {
				"200": openApiJsonResponse("Agent user updated", UpdatedUserResponse),
				...openApiErrorResponses([400, 401, 403, 404, 409]),
			},
		}),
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
				if (
					body.username !== undefined ||
					body.isPublic !== undefined ||
					body.teamId !== undefined ||
					body.internalDescription !== undefined
				) {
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
			if (body.internalDescription !== undefined) updates.agentInternalDescription = body.internalDescription;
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
						}
						if (teamIdUpdate !== undefined) {
							await tx
								.update(schema.agentOwnership)
								.set({ teamId: teamIdUpdate, updatedAt: new Date() })
								.where(eq(schema.agentOwnership.agentUserId, agentUserId));
						}
					});
				} catch (error) {
					if (isHandleRegistryConflict(error)) {
						return c.json({ error: "Username is already taken" }, 409);
					}
					throw error;
				}
			}

			return c.json({ updated: true });
		},
	)

	/** GET /:id/visibility-grants - List organization visibility grants for an agent. */
	.get(
		"/:id/visibility-grants",
		describeRoute({
			description: "List organization visibility grants for an agent.",
			security: [{ bearerAuth: [] }],
			responses: {
				"200": openApiJsonResponse("Visibility grants", VisibilityGrantsResponse),
				...openApiErrorResponses([401, 403, 404]),
			},
		}),
		sValidator("param", IdParam, validationHook),
		async (c) => {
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
		},
	)

	/** POST /:id/visibility-grants - Share agent discoverability with an organization. */
	.post(
		"/:id/visibility-grants",
		describeRoute({
			description: "Share an agent's discoverability with an organization.",
			security: [{ bearerAuth: [] }],
			responses: {
				"200": openApiJsonResponse("Visibility grant", VisibilityGrantResponse),
				...openApiErrorResponses([401, 403, 404]),
			},
		}),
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
			});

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
	.delete(
		"/:id/visibility-grants/:grantId",
		describeRoute({
			description: "Revoke an organization visibility grant for an agent.",
			security: [{ bearerAuth: [] }],
			responses: {
				"200": openApiJsonResponse("Visibility grant deleted", DeletedVisibilityGrantResponse),
				...openApiErrorResponses([401, 403, 404]),
			},
		}),
		sValidator("param", VisibilityGrantParam, validationHook),
		async (c) => {
			const { grantId, id: agentUserId } = c.req.valid("param");
			const user = c.get("user");

			if (!(await getAgentUser(agentUserId))) {
				return c.json({ error: "Agent user not found" }, 404);
			}
			if (user.role === "agent" || !(await canManageAgent(user.id, agentUserId))) {
				return c.json({ error: "You do not have permission to manage this agent" }, 403);
			}

			await db.transaction(async (tx) => {
				await tx
					.delete(schema.agentVisibilityGrant)
					.where(
						and(
							eq(schema.agentVisibilityGrant.id, grantId),
							eq(schema.agentVisibilityGrant.agentUserId, agentUserId),
						),
					);
			});

			return c.json({ deleted: true });
		},
	)

	/** GET /:id/detail - Full agent profile with permission-based access. */
	.get(
		"/:id/detail",
		describeRoute({
			description: "Return a full agent profile with permission-based details and activity.",
			security: [{ bearerAuth: [] }],
			responses: {
				"200": openApiJsonResponse("Agent detail", UserDetailResponse),
				...openApiErrorResponses([401, 403, 404]),
			},
		}),
		sValidator("param", IdParam, validationHook),
		async (c) => {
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
			const owner = await resolveAgentOwnerFromRow(ownership);
			if (!ownership || !owner) {
				return c.json({ error: "Agent owner not found" }, 404);
			}

			const access = await getAgentViewerAccess(caller, agentUserId, targetUser.isPublic, ownership);
			if (!access.canView) {
				return c.json({ error: "You do not have permission to view this user" }, 403);
			}

			const canViewPrivateDetails = caller.id === agentUserId || access.canManage;
			const canListContacts = agentSessionHasCapability(c.get("agentSession"), "contacts:list", {
				scope: "self",
				communicationScope: "contacts",
				agentUserId: caller.id,
				targetUserId: agentUserId,
				isSelf: caller.id === agentUserId,
			});
			const [contacts, stats] = await Promise.all([
				canViewPrivateDetails && canListContacts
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
				getAgentStats(agentUserId, { includeLastActiveAt: targetUser.agentAuthId !== null }),
			]);

			return c.json({
				userId: agentUserId,
				owner,
				ownerHandle: getOwnerHandle(owner),
				name: targetUser.name,
				agentAuthId: canViewPrivateDetails ? targetUser.agentAuthId : null,
				description: targetUser.description,
				...(access.canManage ? { agentInternalDescription: targetUser.agentInternalDescription } : {}),
				username: targetUser.username,
				isPublic: targetUser.isPublic,
				image: targetUser.image,
				joinedAt: ownership.createdAt ?? targetUser.createdAt,
				isAdmin: access.canManage,
				contactCount: stats.contactCount,
				lastActiveAt: targetUser.agentAuthId ? (stats.lastActiveAt?.toISOString() ?? null) : null,
				contacts: contacts.map((contact) => ({
					...contact,
					policy: parseContactPolicy(contact.policy),
				})),
			});
		},
	)

	/** GET /:id/capabilities - Capability grants and agent runtime status. */
	.get(
		"/:id/capabilities",
		describeRoute({
			description: "Return Better Auth runtime status and capability grants for an agent.",
			security: [{ bearerAuth: [] }],
			responses: {
				"200": openApiJsonResponse("Agent capabilities", UserCapabilitiesResponse),
				...openApiErrorResponses([401, 403, 404]),
			},
		}),
		sValidator("param", IdParam, validationHook),
		async (c) => {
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
				.from(schema.agentRuntimeLink)
				.innerJoin(schema.agent, eq(schema.agent.id, schema.agentRuntimeLink.authAgentId))
				.where(
					and(
						eq(schema.agentRuntimeLink.yelloAgentUserId, agentUserId),
						eq(schema.agentRuntimeLink.status, "active"),
					),
				);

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

				capabilities = grants
					.filter((grant) => isYelloAgentCapability(grant.capability))
					.map((g) => ({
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
		},
	)

	/** DELETE /:id - Remove an agent user. */
	.delete(
		"/:id",
		describeRoute({
			description: "Remove an agent user and its relationship-aware lifecycle state.",
			security: [{ bearerAuth: [] }],
			responses: {
				"200": openApiJsonResponse("Agent user removed", DeletedUserResponse),
				...openApiErrorResponses([401, 403, 404]),
			},
		}),
		sValidator("param", IdParam, validationHook),
		async (c) => {
			const { id: agentUserId } = c.req.valid("param");
			const user = c.get("user");

			// Ownership is the authoritative managed-agent identity for lifecycle deletion.
			// A legacy/drifted role must not strand an identity that the generic admin
			// surface deliberately refuses to repair or delete.
			if (!(await getUserById(agentUserId))) {
				return c.json({ error: "Agent user not found" }, 404);
			}
			const ownership = await getAgentOwnership(agentUserId);
			if (!ownership || !ownerCustomerId(ownership)) {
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

			if (!(await deleteAgentAfterRelationshipMutations(agentUserId))) {
				return c.json({ error: "Agent user not found" }, 404);
			}

			return c.json({ removed: true, s2Cleanup: "scheduled" as const });
		},
	)

	/**
	 * POST /:id/api-key - Generate a capability-scoped API key for an agent user.
	 * The granted subset is stored in key metadata and enforced exactly like runtime grants.
	 */
	.post(
		"/:id/api-key",
		describeRoute({
			description: "Mint a capability-scoped API key for an agent user.",
			security: [{ bearerAuth: [] }],
			responses: {
				"200": openApiJsonResponse("Agent API key", CreatedAgentApiKeyResponse),
				...openApiErrorResponses([401, 403, 404]),
			},
		}),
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
	);

export default app;
