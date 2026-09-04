import { type DbTransaction, db } from "@server/db";
import * as schema from "@server/db/schema";
import { AGENT_CAPABILITY } from "@server/features/agents/capabilities";
import { canViewResource } from "@server/features/agents/visibility";
import { loadVisibilityContext } from "@server/features/agents/visibility-context";
import type { AuthenticatedAuthType } from "@server/features/auth";
import { agentHasCapability, requireAgentCapability, requireAuth } from "@server/features/auth";
import { isUniqueViolation } from "@server/infra/postgres-errors";
import {
	SwarmCreateBody,
	SwarmDetailResponse,
	SwarmEndResponse,
	SwarmIdParams,
	SwarmListQuery,
	SwarmListResponse,
	SwarmMemberEnrollBody,
	SwarmMemberEnrollResponse,
	SwarmMemberParams,
	SwarmMemberRemoveResponse,
	SwarmResponse,
	SwarmSummary,
	SwarmUpdateBody,
} from "@server/schemas/swarms";
import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { describeRoute, resolver, validator } from "hono-openapi";

type Database = typeof db | DbTransaction;
type Caller = { userId: string; agent: { id: string } | null };

/** Load a swarm, enforce visibility, and derive caller-specific access. */
async function loadForCaller(database: Database, swarmId: string, caller: Caller, lock = false) {
	// Lock the swarm before any membership or lifecycle mutation.
	if (lock) {
		await database
			.select({ id: schema.swarm.id })
			.from(schema.swarm)
			.where(eq(schema.swarm.id, swarmId))
			.for("update");
	}

	const loaded = await database.query.swarm.findFirst({
		where: { id: { eq: swarmId } },
		with: {
			members: {
				with: {
					agent: {
						with: {
							user: { columns: { username: true } },
							runtime: { columns: { status: true, expiresAt: true } },
						},
					},
				},
				orderBy: { joinedAt: "asc" },
			},
		},
	});
	if (!loaded) {
		throw new HTTPException(404, {
			res: Response.json({ error: "swarm_not_found", message: "Swarm not found" }, { status: 404 }),
		});
	}

	// Expired ephemeral agents no longer count as swarm members.
	const now = new Date();
	loaded.members = loaded.members.filter(
		({ agent }) =>
			agent.kind === "persistent" ||
			(agent.runtime?.status === "active" && (!agent.runtime.expiresAt || agent.runtime.expiresAt > now)),
	);

	// Separate the caller's membership from its loaded agent relation.
	const membership = loaded.members.find((member) => member.agentProfileId === caller.agent?.id) ?? null;
	let membershipRow = null;
	if (membership) {
		const { agent: _agent, ...row } = membership;
		membershipRow = row;
	}
	const ownsSwarm = loaded.ownerUserId === caller.userId;
	const isActiveMember = membership?.status === "active";

	// Nonmembers use the same visibility rules as other user-owned resources.
	if (!ownsSwarm && !isActiveMember) {
		const context = await loadVisibilityContext([caller.userId, loaded.ownerUserId]);
		if (
			!canViewResource(context, caller.userId, {
				userId: loaded.ownerUserId,
				organizationId: loaded.organizationId,
				visibility: loaded.visibility,
			})
		) {
			throw new HTTPException(404, {
				res: Response.json({ error: "swarm_not_found", message: "Swarm not found" }, { status: 404 }),
			});
		}
	}

	const { members, ...swarm } = loaded;
	return {
		swarm,
		members,
		membership: membershipRow,
		canManage: caller.agent ? loaded.createdByAgentId === caller.agent.id : ownsSwarm,
	};
}

type LoadedMember = Awaited<ReturnType<typeof loadForCaller>>["members"][number];

/** Convert an internal membership relation into its public member shape. */
function memberView(member: LoadedMember) {
	const { agent, ...membership } = member;
	if (!agent.user?.username) throw new Error("Swarm member owner has no username");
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
		requireAgentCapability(AGENT_CAPABILITY.swarmsManage),
		describeRoute({
			description: "Create a swarm.",
			security: [{ bearerAuth: [] }],
			responses: {
				201: {
					description: "Created",
					content: { "application/json": { schema: resolver(SwarmSummary) } },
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
				throw new HTTPException(400, {
					res: Response.json(
						{ error: "username_required", message: "Choose a username before creating a swarm" },
						{ status: 400 },
					),
				});
			}

			// Organization visibility requires an active organization.
			const organizationId = agent?.organizationId ?? c.get("activeOrganizationId");
			if (visibility === "organization" && !organizationId) {
				throw new HTTPException(400, {
					res: Response.json(
						{
							error: "organization_required",
							message: "Select an organization before sharing a swarm with it",
						},
						{ status: 400 },
					),
				});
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
					if (!swarm) throw new Error("Unable to create swarm");
					return c.json({ swarm, membership: null }, 201);
				}

				// Agent-created swarms enroll their creator atomically.
				const result = await db.transaction(async (tx) => {
					const [swarm] = await tx.insert(schema.swarm).values(values).returning();
					if (!swarm) throw new Error("Unable to create swarm");

					const [membership] = await tx
						.insert(schema.swarmMember)
						.values({ swarmId: swarm.id, agentProfileId: agent.id })
						.returning();
					if (!membership) throw new Error("Unable to enroll swarm creator");
					return { swarm, membership };
				});
				return c.json(result, 201);
			} catch (error) {
				if (!isUniqueViolation(error)) throw error;
				throw new HTTPException(409, {
					res: Response.json(
						{ error: "swarm_name_taken", message: "An active swarm with this name already exists" },
						{ status: 409 },
					),
				});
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
			},
		}),
		validator("query", SwarmListQuery),
		async (c) => {
			const { status, page, pageSize } = c.req.valid("query");
			const agent = c.get("agent");

			// Humans list every swarm they own.
			if (!agent) {
				const swarms = await db.query.swarm.findMany({
					where: {
						ownerUserId: { eq: c.get("user").id },
						...(status === "all" ? {} : { status: { eq: status } }),
					},
					orderBy: { createdAt: "desc" },
					offset: (page - 1) * pageSize,
					limit: pageSize + 1,
				});

				return c.json({
					data: swarms.slice(0, pageSize).map((swarm) => ({ swarm, membership: null })),
					pagination: {
						page,
						pageSize,
						hasMore: swarms.length > pageSize,
					},
				});
			}

			// Agents list only swarms associated with their membership.
			const membershipFilter =
				status === "all"
					? eq(schema.swarmMember.agentProfileId, agent.id)
					: and(
							eq(schema.swarmMember.agentProfileId, agent.id),
							eq(schema.swarm.status, status),
							...(status === "active" ? [eq(schema.swarmMember.status, "active")] : []),
						);
			const swarms = await db
				.select({
					swarm: schema.swarm,
					membership: schema.swarmMember,
				})
				.from(schema.swarmMember)
				.innerJoin(schema.swarm, eq(schema.swarm.id, schema.swarmMember.swarmId))
				.where(membershipFilter)
				.orderBy(schema.swarmMember.joinedAt)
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
			description: "Show a swarm and its members.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Success",
					content: { "application/json": { schema: resolver(SwarmDetailResponse) } },
				},
			},
		}),
		validator("param", SwarmIdParams),
		async (c) => {
			const loaded = await loadForCaller(db, c.req.valid("param").swarmId, {
				userId: c.get("user").id,
				agent: c.get("agent"),
			});

			// Management requires both creator access and the manage capability.
			const session = c.get("agentSession");
			const capabilityAllowsManagement =
				!session || agentHasCapability(session.agent, AGENT_CAPABILITY.swarmsManage);
			return c.json({
				swarm: loaded.swarm,
				membership: loaded.membership,
				members: loaded.members.map(memberView),
				canManage: loaded.canManage && capabilityAllowsManagement,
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
			},
		}),
		validator("param", SwarmIdParams),
		validator("json", SwarmUpdateBody),
		async (c) => {
			const { visibility } = c.req.valid("json");
			const organizationId = c.get("agent")?.organizationId ?? c.get("activeOrganizationId");
			if (visibility === "organization" && !organizationId) {
				throw new HTTPException(400, {
					res: Response.json(
						{
							error: "organization_required",
							message: "Select an organization before sharing a swarm with it",
						},
						{ status: 400 },
					),
				});
			}

			// Recheck management access while holding the swarm lock.
			const swarm = await db.transaction(async (tx) => {
				const loaded = await loadForCaller(
					tx,
					c.req.valid("param").swarmId,
					{ userId: c.get("user").id, agent: c.get("agent") },
					true,
				);
				if (!loaded.canManage) {
					throw new HTTPException(403, {
						res: Response.json(
							{ error: "swarm_management_forbidden", message: "You cannot manage this swarm" },
							{ status: 403 },
						),
					});
				}
				if (loaded.swarm.status !== "active") {
					throw new HTTPException(409, {
						res: Response.json({ error: "swarm_ended", message: "Swarm has ended" }, { status: 409 }),
					});
				}

				// Keep the organization scope aligned with visibility.
				const [updated] = await tx
					.update(schema.swarm)
					.set({
						visibility,
						organizationId: visibility === "organization" ? organizationId : null,
					})
					.where(eq(schema.swarm.id, loaded.swarm.id))
					.returning();
				if (!updated) throw new Error("Unable to update swarm");
				return updated;
			});
			return c.json(swarm);
		},
	)
	.post(
		"/:swarmId/members",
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
			},
		}),
		validator("param", SwarmIdParams),
		validator("json", SwarmMemberEnrollBody),
		async (c) => {
			const body = c.req.valid("json");

			// Recheck management access while holding the swarm lock.
			const result = await db.transaction(async (tx) => {
				const loaded = await loadForCaller(
					tx,
					c.req.valid("param").swarmId,
					{ userId: c.get("user").id, agent: c.get("agent") },
					true,
				);
				if (!loaded.canManage) {
					throw new HTTPException(403, {
						res: Response.json(
							{ error: "swarm_management_forbidden", message: "You cannot manage this swarm" },
							{ status: 403 },
						),
					});
				}
				if (loaded.swarm.status !== "active") {
					throw new HTTPException(409, {
						res: Response.json({ error: "swarm_ended", message: "Swarm has ended" }, { status: 409 }),
					});
				}

				// Members must be live agents owned by the swarm owner.
				const agent = await tx.query.agentProfile.findFirst({
					where: {
						userId: { eq: loaded.swarm.ownerUserId },
						username: { eq: body.username },
					},
					with: {
						user: { columns: { username: true } },
						runtime: { columns: { status: true, expiresAt: true } },
					},
				});
				if (!agent) {
					throw new HTTPException(404, {
						res: Response.json(
							{ error: "agent_not_found", message: "The swarm owner has no live agent with that username" },
							{ status: 404 },
						),
					});
				}
				if (
					agent.kind !== "persistent" &&
					(agent.runtime?.status !== "active" ||
						(agent.runtime.expiresAt !== null && agent.runtime.expiresAt <= new Date()))
				) {
					throw new HTTPException(401, {
						res: Response.json(
							{ error: "agent_inactive", message: "Agent runtime is not active" },
							{ status: 401 },
						),
					});
				}

				const existing = loaded.members.find((member) => member.agentProfileId === agent.id);
				if (existing?.status === "active") {
					return { member: existing, created: false };
				}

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
				if (!membership) throw new Error("Unable to enroll swarm member");
				return { member: { ...membership, agent }, created: true };
			});

			const response = {
				member: memberView(result.member),
				created: result.created,
			};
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
			},
		}),
		validator("param", SwarmMemberParams),
		async (c) => {
			const { swarmId, agentProfileId } = c.req.valid("param");
			const session = c.get("agentSession");
			const isSelf = c.get("agent")?.id === agentProfileId;
			const capability = isSelf ? AGENT_CAPABILITY.swarmsRead : AGENT_CAPABILITY.swarmsManage;

			// Leaving requires read access; removing another member requires manage access.
			if (session && !agentHasCapability(session.agent, capability)) {
				throw new HTTPException(403, {
					res: Response.json(
						{ error: "capability_required", message: `Requires capability ${capability}` },
						{ status: 403 },
					),
				});
			}

			const status = isSelf ? ("left" as const) : ("removed" as const);

			// Recheck membership access while holding the swarm lock.
			await db.transaction(async (tx) => {
				const loaded = await loadForCaller(tx, swarmId, { userId: c.get("user").id, agent: c.get("agent") }, true);
				if (!isSelf && !loaded.canManage) {
					throw new HTTPException(403, {
						res: Response.json(
							{ error: "swarm_management_forbidden", message: "You cannot manage this swarm" },
							{ status: 403 },
						),
					});
				}

				const target = loaded.members.find(
					(member) => member.agentProfileId === agentProfileId && member.status === "active",
				);
				if (!target) {
					throw new HTTPException(404, {
						res: Response.json(
							{ error: "member_not_found", message: "Active member not found" },
							{ status: 404 },
						),
					});
				}

				// Retain the membership row for lifecycle history.
				await tx
					.update(schema.swarmMember)
					.set({ status, removedAt: new Date() })
					.where(eq(schema.swarmMember.id, target.id));
			});
			return c.json({ swarmId, agentProfileId, status });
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
			},
		}),
		validator("param", SwarmIdParams),
		async (c) => {
			// End the swarm and all active memberships atomically.
			const result = await db.transaction(async (tx) => {
				const loaded = await loadForCaller(
					tx,
					c.req.valid("param").swarmId,
					{ userId: c.get("user").id, agent: c.get("agent") },
					true,
				);
				if (!loaded.canManage) {
					throw new HTTPException(403, {
						res: Response.json(
							{ error: "swarm_management_forbidden", message: "You cannot manage this swarm" },
							{ status: 403 },
						),
					});
				}
				if (loaded.swarm.status !== "active") {
					throw new HTTPException(409, {
						res: Response.json({ error: "swarm_ended", message: "Swarm has already ended" }, { status: 409 }),
					});
				}

				const active = loaded.members.filter((member) => member.status === "active");
				const endedAt = new Date();

				// Use one timestamp for the swarm and its memberships.
				await tx
					.update(schema.swarmMember)
					.set({ status: "removed", removedAt: endedAt })
					.where(and(eq(schema.swarmMember.swarmId, loaded.swarm.id), eq(schema.swarmMember.status, "active")));
				const [swarm] = await tx
					.update(schema.swarm)
					.set({ status: "ended", endedAt })
					.where(eq(schema.swarm.id, loaded.swarm.id))
					.returning();
				if (!swarm) throw new Error("Unable to end swarm");
				return { swarm, removedMembers: active.length };
			});
			return c.json(result);
		},
	);

export default app;
