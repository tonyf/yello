import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { AGENT_CAPABILITY } from "@server/features/agents/capabilities";
import { randomSuffix } from "@server/features/agents/usernames";
import type { AuthenticatedAuthType } from "@server/features/auth";
import { agentHasCapability, requireAgentCapability, requireAuth } from "@server/features/auth";
import {
	enrollSwarmMember,
	findLiveOwnedAgentForEnrollment,
	findSwarmMember,
	listSwarmMembers,
	loadSwarmForCaller,
	memberView,
} from "@server/features/swarms/swarms";
import { reject } from "@server/http/errors";
import { isUniqueViolation } from "@server/infra/postgres-errors";
import {
	SwarmCreateBody,
	SwarmDetailQuery,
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
import { describeRoute, resolver, validator } from "hono-openapi";

const GENERATED_NAME_ATTEMPTS = 5;

async function persistSwarm(
	values: typeof schema.swarm.$inferInsert,
	creatorAgentId: string | undefined,
): Promise<{
	swarm: typeof schema.swarm.$inferSelect;
	membership: typeof schema.swarmMember.$inferSelect | null;
}> {
	if (!creatorAgentId) {
		const [swarm] = await db.insert(schema.swarm).values(values).returning();
		if (!swarm) throw new Error("Unable to create swarm");
		return { swarm, membership: null };
	}

	return db.transaction(async (tx) => {
		const [swarm] = await tx.insert(schema.swarm).values(values).returning();
		if (!swarm) throw new Error("Unable to create swarm");
		const [membership] = await tx
			.insert(schema.swarmMember)
			.values({
				swarmId: swarm.id,
				agentProfileId: creatorAgentId,
			})
			.returning();
		if (!membership) throw new Error("Unable to enroll swarm creator");
		return { swarm, membership };
	});
}

/**
 * Swarms group agents in one account so members can find and message each
 * other. Agent management requires both active membership and the manage
 * capability. Multi-write mutations lock the swarm row so membership changes
 * and runtime revocation commit together or not at all.
 */
const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)

	.post(
		"/",
		requireAgentCapability(AGENT_CAPABILITY.swarmsManage),
		describeRoute({
			description: "Create a swarm. An agent caller is enrolled as a member.",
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
			const agent = c.get("agent");
			const { name: requestedName, visibility } = c.req.valid("json");
			const organizationId = agent?.organizationId ?? c.get("activeOrganizationId");
			if (visibility === "organization" && !organizationId) {
				return reject(400, "organization_required", "Select an organization before sharing a swarm with it");
			}
			const attempts = requestedName ? 1 : GENERATED_NAME_ATTEMPTS;
			for (let attempt = 0; attempt < attempts; attempt += 1) {
				const name = requestedName ?? `swarm-${randomSuffix()}`;
				const values = { ownerUserId: c.get("user").id, organizationId, name, visibility };
				try {
					const created = await persistSwarm(values, agent?.id);
					return c.json(created, 201);
				} catch (error) {
					if (!isUniqueViolation(error)) throw error;
					if (requestedName || attempt === attempts - 1) {
						return reject(409, "swarm_name_taken", "An active swarm with this name already exists");
					}
				}
			}
			throw new Error("Unable to allocate a swarm name");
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
			const { status } = c.req.valid("query");
			const agent = c.get("agent");
			if (!agent) {
				const swarms = await db.query.swarm.findMany({
					where: {
						ownerUserId: { eq: c.get("user").id },
						...(status === "all" ? {} : { status: { eq: status } }),
					},
					orderBy: { createdAt: "desc" },
				});
				return c.json({ swarms: swarms.map((swarm) => ({ swarm, membership: null })) }, 200);
			}
			// Ending a swarm removes every membership, so history is only reachable beyond the active filter.
			const memberships = await db.query.swarmMember.findMany({
				where: { agentProfileId: { eq: agent.id }, ...(status === "active" ? { status: { eq: "active" } } : {}) },
				with: { swarm: true },
				orderBy: { joinedAt: "asc" },
			});
			const swarms = memberships
				.filter(({ swarm }) => status === "all" || swarm.status === status)
				.map(({ swarm, ...membership }) => ({ swarm, membership }));
			return c.json({ swarms }, 200);
		},
	)

	.get(
		"/:swarmId",
		requireAgentCapability(AGENT_CAPABILITY.swarmsRead),
		describeRoute({
			description: "Show a swarm with one page of members and their handles.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Success",
					content: { "application/json": { schema: resolver(SwarmDetailResponse) } },
				},
			},
		}),
		validator("param", SwarmIdParams),
		validator("query", SwarmDetailQuery),
		async (c) => {
			const swarmId = c.req.valid("param").swarmId;
			const { page, pageSize } = c.req.valid("query");
			const { swarm, membership, canManage } = await loadSwarmForCaller(db, swarmId, {
				userId: c.get("user").id,
				agent: c.get("agent"),
			});
			const { members, pagination } = await listSwarmMembers(db, swarmId, page, pageSize);
			const session = c.get("agentSession");
			const capabilityAllowsManagement =
				!session || agentHasCapability(session.agent, AGENT_CAPABILITY.swarmsManage);
			return c.json(
				{
					swarm,
					membership,
					members: members.map(memberView),
					canManage: canManage && capabilityAllowsManagement,
					pagination,
				},
				200,
			);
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
				return reject(400, "organization_required", "Select an organization before sharing a swarm with it");
			}
			const swarm = await db.transaction(async (tx) => {
				const loaded = await loadSwarmForCaller(
					tx,
					c.req.valid("param").swarmId,
					{ userId: c.get("user").id, agent: c.get("agent") },
					true,
				);
				if (!loaded.canManage) reject(403, "swarm_management_forbidden", "You cannot manage this swarm");
				if (loaded.swarm.status !== "active") reject(409, "swarm_ended", "Swarm has ended");
				const [updated] = await tx
					.update(schema.swarm)
					.set({ visibility, ...(visibility === "organization" ? { organizationId } : {}) })
					.where(eq(schema.swarm.id, loaded.swarm.id))
					.returning();
				return updated;
			});
			if (!swarm) return reject(404, "swarm_not_found", "Swarm not found");
			return c.json(swarm, 200);
		},
	)

	.post(
		"/:swarmId/members",
		requireAgentCapability(AGENT_CAPABILITY.swarmsManage),
		describeRoute({
			description: "Enroll an agent from the swarm's account.",
			security: [{ bearerAuth: [] }],
			responses: {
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
			const { member, created, agent } = await db.transaction(async (tx) => {
				const loaded = await loadSwarmForCaller(
					tx,
					c.req.valid("param").swarmId,
					{ userId: c.get("user").id, agent: c.get("agent") },
					true,
				);
				if (!loaded.canManage) reject(403, "swarm_management_forbidden", "You cannot manage this swarm");
				// A retired subagent keeps its profile for swarm history; only a live profile can join.
				const agent = await findLiveOwnedAgentForEnrollment(tx, loaded.swarm.ownerUserId, body.username);
				if (!agent) return reject(404, "agent_not_found", "The swarm owner has no live agent with that username");
				const enrolled = await enrollSwarmMember(tx, loaded.swarm, {
					agentProfileId: agent.id,
				});
				return { ...enrolled, agent };
			});
			return c.json({ member: memberView({ ...member, agent }), created }, created ? 201 : 200);
		},
	)

	.delete(
		"/:swarmId/members/:agentProfileId",
		requireAgentCapability(AGENT_CAPABILITY.swarmsRead),
		describeRoute({
			description:
				"Remove a member. Members may leave themselves; active members with management permission may remove others.",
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
			if (!isSelf && session && !agentHasCapability(session.agent, AGENT_CAPABILITY.swarmsManage)) {
				return c.json({ error: `Requires capability ${AGENT_CAPABILITY.swarmsManage}` }, 403);
			}
			const status = isSelf ? ("left" as const) : ("removed" as const);
			await db.transaction(async (tx) => {
				const loaded = await loadSwarmForCaller(
					tx,
					swarmId,
					{ userId: c.get("user").id, agent: c.get("agent") },
					true,
				);
				if (!isSelf && !loaded.canManage) {
					reject(403, "swarm_management_forbidden", "You cannot manage this swarm");
				}
				const target = await findSwarmMember(tx, swarmId, agentProfileId);
				if (target?.status !== "active") return reject(404, "member_not_found", "Active member not found");
				await tx
					.update(schema.swarmMember)
					.set({ status, removedAt: new Date() })
					.where(eq(schema.swarmMember.id, target.id));
			});
			return c.json({ swarmId, agentProfileId, status }, 200);
		},
	)

	.post(
		"/:swarmId/end",
		requireAgentCapability(AGENT_CAPABILITY.swarmsManage),
		describeRoute({
			description: "End a swarm and remove every member.",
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
			const result = await db.transaction(async (tx) => {
				const loaded = await loadSwarmForCaller(
					tx,
					c.req.valid("param").swarmId,
					{ userId: c.get("user").id, agent: c.get("agent") },
					true,
				);
				if (!loaded.canManage) reject(403, "swarm_management_forbidden", "You cannot manage this swarm");
				if (loaded.swarm.status !== "active") reject(409, "swarm_ended", "Swarm has already ended");
				const now = new Date();
				const removed = await tx
					.update(schema.swarmMember)
					.set({ status: "removed", removedAt: now })
					.where(and(eq(schema.swarmMember.swarmId, loaded.swarm.id), eq(schema.swarmMember.status, "active")))
					.returning({ id: schema.swarmMember.id });
				const [swarm] = await tx
					.update(schema.swarm)
					.set({ status: "ended", endedAt: now })
					.where(eq(schema.swarm.id, loaded.swarm.id))
					.returning();
				if (!swarm) throw new Error("Unable to end swarm");
				return { swarm, removedMembers: removed.length };
			});
			return c.json(result, 200);
		},
	);

export default app;
