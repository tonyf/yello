import { type DbTransaction, db } from "@server/db";
import * as schema from "@server/db/schema";
import { liveAgentProfileCondition } from "@server/features/agents/agent-profile-lifecycle";
import { AGENT_CAPABILITY } from "@server/features/agents/capabilities";
import { canViewResource } from "@server/features/agents/visibility";
import { loadVisibilityContext } from "@server/features/agents/visibility-context";
import type { AuthenticatedAuthType } from "@server/features/auth";
import { agentHasCapability, requireAgentCapability, requireAuth } from "@server/features/auth";
import { publishSwarmChange } from "@server/features/swarms/events";
import { summarizeSwarmMembers } from "@server/features/swarms/overview";
import { swarmViewers } from "@server/features/swarms/viewers";
import { serverUsageIdentity, trackServerOperation } from "@server/http/server-usage";
import { isUniqueViolation } from "@server/infra/postgres-errors";
import { captureServerUsage } from "@server/infra/server-usage";
import { ForbiddenResponse } from "@server/schemas/common";
import {
	SWARM_ERROR_SCHEMAS,
	SWARM_ERRORS,
	SwarmCreateBadRequestResponse,
	SwarmCreateBody,
	SwarmDetailQuery,
	SwarmDetailResponse,
	SwarmEndResponse,
	SwarmEnrollConflictResponse,
	SwarmEnrollNotFoundResponse,
	type SwarmErrorType,
	SwarmIdParams,
	SwarmListQuery,
	SwarmListResponse,
	SwarmMemberEnrollBody,
	SwarmMemberEnrollResponse,
	SwarmMemberParams,
	SwarmMemberRemoveResponse,
	SwarmRemoveNotFoundResponse,
	SwarmResponse,
	SwarmSummary,
	SwarmUpdateBody,
} from "@server/schemas/swarms";
import { and, eq, ilike, inArray, or } from "drizzle-orm";
import { Hono } from "hono";
import { describeRoute, resolver, validator } from "hono-openapi";
import { HTTPException } from "hono/http-exception";

function reject(error: SwarmErrorType): never {
	const { status, message } = SWARM_ERRORS[error];
	throw new HTTPException(status, { res: Response.json({ error, message }, { status }) });
}

/** Load a swarm, enforce visibility, and derive caller-specific access. */
async function loadForCaller(
	database: typeof db | DbTransaction,
	swarmId: string,
	caller: {
		userId: string;
		agent: { id: string; organizationId: string | null } | null;
	},
	options: { lockForUpdate?: boolean } = {},
) {
	// Lock the swarm before any membership or lifecycle mutation.
	if (options.lockForUpdate) {
		await database
			.select({ id: schema.swarm.id })
			.from(schema.swarm)
			.where(eq(schema.swarm.id, swarmId))
			.for("update");
	}

	const [loaded, foundMembership] = await Promise.all([
		database.query.swarm.findFirst({ where: { id: { eq: swarmId } } }),
		caller.agent
			? database.query.swarmMember.findFirst({
					where: { swarmId: { eq: swarmId }, agentProfileId: { eq: caller.agent.id } },
				})
			: null,
	]);

	if (!loaded) {
		reject("swarm_not_found");
	}

	const membership = foundMembership ?? null;
	const ownsSwarm = caller.agent === null && loaded.ownerUserId === caller.userId;
	const isActiveMember = membership?.status === "active";

	const [ownedMember] =
		!caller.agent && !ownsSwarm
			? await database
					.select({ id: schema.swarmMember.id })
					.from(schema.swarmMember)
					.innerJoin(schema.agentProfile, eq(schema.agentProfile.id, schema.swarmMember.agentProfileId))
					.leftJoin(schema.agentAuth, eq(schema.agentAuth.id, schema.agentProfile.agentAuthId))
					.where(
						and(
							eq(schema.swarmMember.swarmId, swarmId),
							eq(schema.swarmMember.status, "active"),
							eq(schema.agentProfile.userId, caller.userId),
							liveAgentProfileCondition(),
						),
					)
					.limit(1)
			: [];

	// Nonmembers use the same visibility rules as other user-owned resources.
	if (!ownsSwarm && !isActiveMember && !ownedMember) {
		const isVisible = await swarmVisibleToNonmember(loaded, caller);

		if (!isVisible) {
			reject("swarm_not_found");
		}
	}

	return {
		swarm: loaded,
		membership,
		// Creator management ends when the creator's membership is no longer active.
		canManage: caller.agent ? isActiveMember && loaded.createdByAgentId === caller.agent.id : ownsSwarm,
	};
}

/** Convert an internal membership relation into its public member shape. */
function memberView(
	member: typeof schema.swarmMember.$inferSelect & {
		agent: {
			username: string;
			name: string;
			description: string | null;
			user: { username: string | null } | null;
		};
	},
) {
	const { agent, ...membership } = member;

	if (!agent.user?.username) {
		throw new Error("Swarm member owner has no username");
	}

	return {
		...membership,
		handle: `${agent.user.username}/${agent.username}`,
		username: agent.username,
		name: agent.name,
		description: agent.description,
	};
}

const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)
	.post(
		"/",
		trackServerOperation("swarm_create"),
		requireAgentCapability(AGENT_CAPABILITY.swarmsManage),
		describeRoute({
			description: "Create a swarm.",
			security: [{ bearerAuth: [] }],
			responses: {
				201: {
					description: "Created",
					content: { "application/json": { schema: resolver(SwarmSummary) } },
				},
				400: {
					description: "A username or organization is required.",
					content: { "application/json": { schema: resolver(SwarmCreateBadRequestResponse) } },
				},
				403: {
					description: "The caller lacks the required capability.",
					content: { "application/json": { schema: resolver(ForbiddenResponse) } },
				},
				409: {
					description: "An active swarm already uses the requested name.",
					content: { "application/json": { schema: resolver(SWARM_ERROR_SCHEMAS.swarm_name_taken) } },
				},
			},
		}),
		validator("json", SwarmCreateBody),
		async (c) => {
			const { name, visibility } = c.req.valid("json");
			const agent = c.get("agent");
			const user = c.get("user");

			// Member handles require the owner's username.
			const owner = await db.query.user.findFirst({
				where: { id: { eq: user.id } },
				columns: { username: true },
			});

			if (!owner?.username) {
				reject("username_required");
			}

			// Organization visibility requires an active organization.
			const organizationId = agent?.organizationId ?? c.get("activeOrganizationId");

			if (visibility === "organization" && !organizationId) {
				reject("organization_required");
			}

			const values = {
				ownerUserId: user.id,
				createdByAgentId: agent?.id ?? null,
				organizationId: visibility === "organization" ? organizationId : null,
				name,
				visibility,
			};

			try {
				// Human-created swarms do not have a creator membership.
				if (!agent) {
					const [swarm] = await db.insert(schema.swarm).values(values).returning();

					if (!swarm) {
						throw new Error("Unable to create swarm");
					}

					captureServerUsage({ event: "swarm_created" }, serverUsageIdentity(c));
					publishSwarmChange({ userIds: [swarm.ownerUserId], swarmId: swarm.id, kinds: ["swarms"] });

					return c.json({ swarm, membership: null }, 201);
				}

				// Agent-created swarms enroll their creator atomically.
				const result = await db.transaction(async (tx) => {
					const [swarm] = await tx.insert(schema.swarm).values(values).returning();

					if (!swarm) {
						throw new Error("Unable to create swarm");
					}

					const [membership] = await tx
						.insert(schema.swarmMember)
						.values({ swarmId: swarm.id, agentProfileId: agent.id })
						.returning();

					if (!membership) {
						throw new Error("Unable to enroll swarm creator");
					}

					return { swarm, membership };
				});

				captureServerUsage({ event: "swarm_created" }, serverUsageIdentity(c));
				captureServerUsage({ event: "swarm_member_joined" }, serverUsageIdentity(c));
				publishSwarmChange({ userIds: [result.swarm.ownerUserId], swarmId: result.swarm.id, kinds: ["swarms"] });

				return c.json(result, 201);
			} catch (error) {
				if (!isUniqueViolation(error)) {
					throw error;
				}

				reject("swarm_name_taken");
			}
		},
	)
	.get(
		"/",
		requireAgentCapability(AGENT_CAPABILITY.swarmsRead),
		describeRoute({
			description: "List swarms the caller owns or belongs to.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Success",
					content: { "application/json": { schema: resolver(SwarmListResponse) } },
				},
				403: {
					description: "The caller lacks the required capability.",
					content: { "application/json": { schema: resolver(ForbiddenResponse) } },
				},
			},
		}),
		validator("query", SwarmListQuery),
		async (c) => {
			const { status, page, pageSize, search } = c.req.valid("query");
			const agent = c.get("agent");
			const searchPattern = search ? `%${search.replace(/[\\%_]/g, "\\$&")}%` : undefined;

			// Humans list owned swarms and groups with one of their active agents.
			if (!agent) {
				const participating = await db
					.select({ swarmId: schema.swarmMember.swarmId })
					.from(schema.swarmMember)
					.innerJoin(schema.agentProfile, eq(schema.agentProfile.id, schema.swarmMember.agentProfileId))
					.leftJoin(schema.agentAuth, eq(schema.agentAuth.id, schema.agentProfile.agentAuthId))
					.where(
						and(
							eq(schema.agentProfile.userId, c.get("user").id),
							eq(schema.swarmMember.status, "active"),
							liveAgentProfileCondition(),
						),
					);

				const where: NonNullable<Parameters<typeof db.query.swarm.findMany>[0]>["where"] = {
					OR: [
						{ ownerUserId: { eq: c.get("user").id } },
						...(participating.length ? [{ id: { in: participating.map((m) => m.swarmId) } }] : []),
					],
				};

				if (status !== "all") where.status = { eq: status };

				if (searchPattern) where.name = { ilike: searchPattern };

				const swarms = await db.query.swarm.findMany({
					where,
					orderBy: { createdAt: "desc", id: "desc" },
					offset: (page - 1) * pageSize,
					limit: pageSize + 1,
				});

				const pageSwarms = swarms.slice(0, pageSize);

				const { overviews, creators } = await swarmListOverviews(pageSwarms);

				return c.json({
					data: pageSwarms.map((swarm) => ({
						swarm,
						membership: null,
						overview: {
							...(overviews.get(swarm.id) ?? { memberCount: 0, members: [], online: 0, offline: 0, unknown: 0 }),
							creatorName: creators.find((creator) => creator.id === swarm.createdByAgentId)?.name ?? null,
						},
					})),
					pagination: {
						page,
						pageSize,
						hasMore: swarms.length > pageSize,
					},
				});
			}

			// Agents list only swarms associated with their membership.
			const historicalMembershipVisibility =
				agent.organizationId !== null
					? or(
							eq(schema.swarm.visibility, "public"),
							and(
								eq(schema.swarm.visibility, "organization"),
								eq(schema.swarm.organizationId, agent.organizationId),
							),
						)
					: eq(schema.swarm.visibility, "public");

			const swarms = await db
				.select({
					swarm: schema.swarm,
					membership: schema.swarmMember,
				})
				.from(schema.swarmMember)
				.innerJoin(schema.swarm, eq(schema.swarm.id, schema.swarmMember.swarmId))
				.where(
					and(
						eq(schema.swarmMember.agentProfileId, agent.id),
						status === "all" ? undefined : eq(schema.swarm.status, status),
						searchPattern ? ilike(schema.swarm.name, searchPattern) : undefined,
						or(eq(schema.swarmMember.status, "active"), historicalMembershipVisibility),
					),
				)
				.orderBy(schema.swarmMember.joinedAt, schema.swarmMember.id)
				.offset((page - 1) * pageSize)
				.limit(pageSize + 1);

			return c.json({
				data: swarms.slice(0, pageSize),
				pagination: {
					page,
					pageSize,
					hasMore: swarms.length > pageSize,
				},
			});
		},
	)
	.get(
		"/:swarmId",
		requireAgentCapability(AGENT_CAPABILITY.swarmsRead),
		describeRoute({
			description: "Show a swarm and one page of its members.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Success",
					content: { "application/json": { schema: resolver(SwarmDetailResponse) } },
				},
				403: {
					description: "The caller lacks the required capability.",
					content: { "application/json": { schema: resolver(ForbiddenResponse) } },
				},
				404: {
					description: "The swarm was not found or is not visible to the caller.",
					content: { "application/json": { schema: resolver(SWARM_ERROR_SCHEMAS.swarm_not_found) } },
				},
			},
		}),
		validator("param", SwarmIdParams),
		validator("query", SwarmDetailQuery),
		async (c) => {
			const swarmId = c.req.valid("param").swarmId;
			const { page, pageSize } = c.req.valid("query");

			const loaded = await loadForCaller(db, swarmId, {
				userId: c.get("user").id,
				agent: c.get("agent"),
			});

			// Return one stable page of live member profiles.
			const rows = await db
				.select({
					membership: schema.swarmMember,
					agent: {
						username: schema.agentProfile.username,
						name: schema.agentProfile.name,
						description: schema.agentProfile.description,
					},
					ownerUsername: schema.user.username,
				})
				.from(schema.swarmMember)
				.innerJoin(schema.agentProfile, eq(schema.agentProfile.id, schema.swarmMember.agentProfileId))
				.innerJoin(schema.user, eq(schema.user.id, schema.agentProfile.userId))
				.leftJoin(schema.agentAuth, eq(schema.agentAuth.id, schema.agentProfile.agentAuthId))
				.where(and(eq(schema.swarmMember.swarmId, swarmId), liveAgentProfileCondition()))
				.orderBy(schema.swarmMember.joinedAt, schema.swarmMember.id)
				.offset((page - 1) * pageSize)
				.limit(pageSize + 1);

			return c.json({
				swarm: loaded.swarm,
				membership: loaded.membership,
				members: rows.slice(0, pageSize).map((row) =>
					memberView({
						...row.membership,
						agent: { ...row.agent, user: { username: row.ownerUsername } },
					}),
				),
				pagination: {
					page,
					pageSize,
					hasMore: rows.length > pageSize,
				},
				// A read-scoped JWT omits manage grants even for a manager.
				// Report resource access; mutations separately enforce their capability.
				canManage: loaded.canManage,
			});
		},
	)
	.patch(
		"/:swarmId",
		requireAgentCapability(AGENT_CAPABILITY.swarmsManage),
		describeRoute({
			description: "Update a swarm's visibility.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Updated",
					content: { "application/json": { schema: resolver(SwarmResponse) } },
				},
				400: {
					description: "Organization visibility requires an active organization.",
					content: { "application/json": { schema: resolver(SWARM_ERROR_SCHEMAS.organization_required) } },
				},
				403: {
					description: "The caller lacks the required capability or management access.",
					content: { "application/json": { schema: resolver(ForbiddenResponse) } },
				},
				404: {
					description: "The swarm was not found or is not visible to the caller.",
					content: { "application/json": { schema: resolver(SWARM_ERROR_SCHEMAS.swarm_not_found) } },
				},
				409: {
					description: "The swarm has ended.",
					content: { "application/json": { schema: resolver(SWARM_ERROR_SCHEMAS.swarm_ended) } },
				},
			},
		}),
		validator("param", SwarmIdParams),
		validator("json", SwarmUpdateBody),
		async (c) => {
			const { swarmId } = c.req.valid("param");
			const { visibility } = c.req.valid("json");
			const organizationId = c.get("agent")?.organizationId ?? c.get("activeOrganizationId");

			if (visibility === "organization" && !organizationId) {
				reject("organization_required");
			}

			// Recheck management access while holding the swarm lock.
			let viewers: string[] = [];

			const swarm = await db.transaction(async (tx) => {
				const loaded = await loadForCaller(
					tx,
					swarmId,
					{ userId: c.get("user").id, agent: c.get("agent") },
					{ lockForUpdate: true },
				);

				if (!loaded.canManage) {
					reject("swarm_management_forbidden");
				}

				if (loaded.swarm.status !== "active") {
					reject("swarm_ended");
				}

				viewers = await swarmViewers(tx, swarmId, loaded.swarm.ownerUserId);

				// Keep the organization scope aligned with visibility.
				const [updated] = await tx
					.update(schema.swarm)
					.set({
						visibility,
						organizationId: visibility === "organization" ? organizationId : null,
					})
					.where(eq(schema.swarm.id, loaded.swarm.id))
					.returning();

				if (!updated) {
					throw new Error("Unable to update swarm");
				}

				return updated;
			});

			publishSwarmChange({ userIds: viewers, swarmId, kinds: ["swarms"] });

			return c.json(swarm);
		},
	)
	.post(
		"/:swarmId/members",
		trackServerOperation("swarm_join"),
		requireAgentCapability(AGENT_CAPABILITY.swarmsManage),
		describeRoute({
			description: "Enroll an agent owned by the swarm owner.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Existing membership",
					content: { "application/json": { schema: resolver(SwarmMemberEnrollResponse) } },
				},
				201: {
					description: "Created",
					content: { "application/json": { schema: resolver(SwarmMemberEnrollResponse) } },
				},
				403: {
					description: "The caller lacks the required capability or management access.",
					content: { "application/json": { schema: resolver(ForbiddenResponse) } },
				},
				404: {
					description: "The swarm or requested agent was not found.",
					content: { "application/json": { schema: resolver(SwarmEnrollNotFoundResponse) } },
				},
				409: {
					description: "The swarm has ended or the requested agent runtime is inactive.",
					content: { "application/json": { schema: resolver(SwarmEnrollConflictResponse) } },
				},
			},
		}),
		validator("param", SwarmIdParams),
		validator("json", SwarmMemberEnrollBody),
		async (c) => {
			const { swarmId } = c.req.valid("param");
			const { username } = c.req.valid("json");

			// Recheck management access while holding the swarm lock.
			let viewers: string[] = [];

			const result = await db.transaction(async (tx) => {
				const loaded = await loadForCaller(
					tx,
					swarmId,
					{ userId: c.get("user").id, agent: c.get("agent") },
					{ lockForUpdate: true },
				);

				if (!loaded.canManage) {
					reject("swarm_management_forbidden");
				}

				if (loaded.swarm.status !== "active") {
					reject("swarm_ended");
				}

				// Members must be live agents owned by the swarm owner.
				const agent = await tx.query.agentProfile.findFirst({
					where: {
						userId: { eq: loaded.swarm.ownerUserId },
						username: { eq: username },
					},
					with: {
						user: { columns: { username: true } },
						runtime: { columns: { status: true, expiresAt: true } },
					},
				});

				if (!agent) {
					reject("agent_not_found");
				}

				if (
					agent.kind !== "persistent" &&
					(agent.runtime?.status !== "active" ||
						(agent.runtime.expiresAt !== null && agent.runtime.expiresAt <= new Date()))
				) {
					reject("agent_inactive");
				}

				const existing = await tx.query.swarmMember.findFirst({
					where: { swarmId: { eq: loaded.swarm.id }, agentProfileId: { eq: agent.id } },
					with: { agent: { with: { user: { columns: { username: true } } } } },
				});

				if (existing?.status === "active") {
					return { member: existing, created: false };
				}

				viewers = await swarmViewers(tx, swarmId, loaded.swarm.ownerUserId);

				// Reactivate historical memberships instead of duplicating them.
				const [membership] = await tx
					.insert(schema.swarmMember)
					.values({ swarmId: loaded.swarm.id, agentProfileId: agent.id })
					.onConflictDoUpdate({
						target: [schema.swarmMember.swarmId, schema.swarmMember.agentProfileId],
						set: {
							status: "active",
							joinedAt: new Date(),
							removedAt: null,
						},
					})
					.returning();

				if (!membership) {
					throw new Error("Unable to enroll swarm member");
				}

				return { member: { ...membership, agent }, created: true };
			});

			if (result.created) captureServerUsage({ event: "swarm_member_joined" }, serverUsageIdentity(c));

			const response = {
				member: memberView(result.member),
				created: result.created,
			};

			if (result.created)
				publishSwarmChange({ userIds: viewers, swarmId, kinds: ["swarms", "board", "notifications"] });

			return result.created ? c.json(response, 201) : c.json(response, 200);
		},
	)
	.delete(
		"/:swarmId/members/:agentProfileId",
		describeRoute({
			description: "Leave a swarm or remove one of its members.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Success",
					content: { "application/json": { schema: resolver(SwarmMemberRemoveResponse) } },
				},
				403: {
					description: "The caller lacks the required capability or management access.",
					content: { "application/json": { schema: resolver(ForbiddenResponse) } },
				},
				404: {
					description: "The swarm or active member was not found.",
					content: { "application/json": { schema: resolver(SwarmRemoveNotFoundResponse) } },
				},
				409: {
					description: "The swarm creator cannot leave.",
					content: {
						"application/json": { schema: resolver(SWARM_ERROR_SCHEMAS.swarm_creator_cannot_leave) },
					},
				},
			},
		}),
		validator("param", SwarmMemberParams),
		async (c) => {
			const { swarmId, agentProfileId } = c.req.valid("param");
			const session = c.get("agentSession");
			const isSelfRemoval = c.get("agent")?.id === agentProfileId;
			const requiredCapability = isSelfRemoval ? AGENT_CAPABILITY.swarmsRead : AGENT_CAPABILITY.swarmsManage;

			// Leaving requires read access; removing another member requires manage access.
			if (session && !agentHasCapability(session.agent, requiredCapability)) {
				reject("capability_required");
			}

			const membershipStatus = isSelfRemoval ? ("left" as const) : ("removed" as const);

			// Recheck membership access while holding the swarm lock.
			let viewers: string[] = [];
			await db.transaction(async (tx) => {
				const loaded = await loadForCaller(
					tx,
					swarmId,
					{ userId: c.get("user").id, agent: c.get("agent") },
					{ lockForUpdate: true },
				);

				if (!isSelfRemoval && !loaded.canManage) {
					const ownsTarget =
						!c.get("agent") &&
						(await tx.query.agentProfile.findFirst({
							where: { id: { eq: agentProfileId }, userId: { eq: c.get("user").id } },
							columns: { id: true },
						}));

					if (!ownsTarget) reject("swarm_management_forbidden");
				}

				const target = await tx.query.swarmMember.findFirst({
					where: { swarmId: { eq: loaded.swarm.id }, agentProfileId: { eq: agentProfileId } },
				});

				if (target?.status !== "active") {
					reject("member_not_found");
				}

				// The creating agent remains a member until the owner removes it or ends the swarm.
				if (isSelfRemoval && loaded.swarm.createdByAgentId === agentProfileId) {
					reject("swarm_creator_cannot_leave");
				}

				viewers = await swarmViewers(tx, swarmId, loaded.swarm.ownerUserId);

				// Retain the membership row for lifecycle history.
				await tx
					.update(schema.swarmMember)
					.set({ status: membershipStatus, removedAt: new Date() })
					.where(eq(schema.swarmMember.id, target.id));
			});

			publishSwarmChange({ userIds: viewers, swarmId, kinds: ["swarms", "board", "notifications"] });

			return c.json({ swarmId, agentProfileId, status: membershipStatus });
		},
	)
	.post(
		"/:swarmId/end",
		requireAgentCapability(AGENT_CAPABILITY.swarmsManage),
		describeRoute({
			description: "End a swarm.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Success",
					content: { "application/json": { schema: resolver(SwarmEndResponse) } },
				},
				403: {
					description: "The caller lacks the required capability or management access.",
					content: { "application/json": { schema: resolver(ForbiddenResponse) } },
				},
				404: {
					description: "The swarm was not found or is not visible to the caller.",
					content: { "application/json": { schema: resolver(SWARM_ERROR_SCHEMAS.swarm_not_found) } },
				},
				409: {
					description: "The swarm has ended.",
					content: { "application/json": { schema: resolver(SWARM_ERROR_SCHEMAS.swarm_ended) } },
				},
			},
		}),
		validator("param", SwarmIdParams),
		async (c) => {
			const { swarmId } = c.req.valid("param");

			// End the swarm and all active memberships atomically.
			let viewers: string[] = [];
			let inviteViewers: string[] = [];

			const result = await db.transaction(async (tx) => {
				const loaded = await loadForCaller(
					tx,
					swarmId,
					{ userId: c.get("user").id, agent: c.get("agent") },
					{ lockForUpdate: true },
				);

				if (!loaded.canManage) {
					reject("swarm_management_forbidden");
				}

				if (loaded.swarm.status !== "active") {
					reject("swarm_ended");
				}

				viewers = await swarmViewers(tx, swarmId, loaded.swarm.ownerUserId);

				const invitations = await tx
					.select({
						fromUserId: schema.swarmInvitation.fromUserId,
						toUserId: schema.swarmInvitation.toUserId,
						status: schema.swarmInvitation.status,
					})
					.from(schema.swarmInvitation)
					.where(
						and(
							eq(schema.swarmInvitation.swarmId, swarmId),
							inArray(schema.swarmInvitation.status, ["pending", "pending_approval"]),
						),
					);

				inviteViewers = invitations.flatMap((invite) =>
					invite.status === "pending_approval"
						? [invite.fromUserId]
						: invite.status === "pending"
							? [invite.fromUserId, invite.toUserId]
							: [],
				);

				const endedAt = new Date();

				// Use one timestamp for the swarm and its memberships.
				const removed = await tx
					.update(schema.swarmMember)
					.set({ status: "removed", removedAt: endedAt })
					.where(and(eq(schema.swarmMember.swarmId, loaded.swarm.id), eq(schema.swarmMember.status, "active")))
					.returning({ id: schema.swarmMember.id });

				const [swarm] = await tx
					.update(schema.swarm)
					.set({ status: "ended", endedAt })
					.where(eq(schema.swarm.id, loaded.swarm.id))
					.returning();

				if (!swarm) {
					throw new Error("Unable to end swarm");
				}

				return { swarm, removedMembers: removed.length };
			});

			publishSwarmChange({ userIds: viewers, swarmId, kinds: ["swarms", "board", "notifications"] });
			publishSwarmChange({ userIds: inviteViewers, kinds: ["invitations"] });

			return c.json(result);
		},
	);

export default app;

async function swarmVisibleToNonmember(
	loaded: typeof schema.swarm.$inferSelect,
	caller: { userId: string; agent: { organizationId: string | null } | null },
) {
	let isVisible: boolean;

	// A sibling agent does not inherit its human owner's private swarm access.
	if (caller.agent && caller.userId === loaded.ownerUserId) {
		isVisible =
			loaded.visibility === "public" ||
			(loaded.visibility === "organization" &&
				caller.agent.organizationId !== null &&
				caller.agent.organizationId === loaded.organizationId);
	} else {
		const visibilityContext = await loadVisibilityContext([caller.userId, loaded.ownerUserId]);
		isVisible = canViewResource(visibilityContext, caller.userId, {
			userId: loaded.ownerUserId,
			organizationId: loaded.organizationId,
			visibility: loaded.visibility,
		});
	}

	return isVisible;
}

async function swarmListOverviews(pageSwarms: (typeof schema.swarm.$inferSelect)[]) {
	const rows = pageSwarms.length
		? await db
				.select({
					swarmId: schema.swarmMember.swarmId,
					agentProfileId: schema.agentProfile.id,
					name: schema.agentProfile.name,
				})
				.from(schema.swarmMember)
				.innerJoin(schema.agentProfile, eq(schema.agentProfile.id, schema.swarmMember.agentProfileId))
				.leftJoin(schema.agentAuth, eq(schema.agentAuth.id, schema.agentProfile.agentAuthId))
				.where(
					and(
						inArray(
							schema.swarmMember.swarmId,
							pageSwarms.map((s) => s.id),
						),
						eq(schema.swarmMember.status, "active"),
						liveAgentProfileCondition(),
					),
				)
				.orderBy(schema.swarmMember.joinedAt, schema.swarmMember.id)
		: [];

	const creatorIds = pageSwarms.flatMap((s) => (s.createdByAgentId ? [s.createdByAgentId] : []));

	const creators = creatorIds.length
		? await db
				.select({ id: schema.agentProfile.id, name: schema.agentProfile.name })
				.from(schema.agentProfile)
				.where(inArray(schema.agentProfile.id, creatorIds))
		: [];

	const overviews = await summarizeSwarmMembers(rows);

	return { overviews, creators };
}
