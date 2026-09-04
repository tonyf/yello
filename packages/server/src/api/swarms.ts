import { type DbTransaction, db } from "@server/db";
import * as schema from "@server/db/schema";
import { AGENT_CAPABILITY } from "@server/features/agents/capabilities";
import { canViewResource } from "@server/features/agents/visibility";
import { loadVisibilityContext } from "@server/features/agents/visibility-context";
import type { AuthenticatedAuthType } from "@server/features/auth";
import { agentHasCapability, requireAgentCapability, requireAuth } from "@server/features/auth";
import { isUniqueViolation } from "@server/infra/postgres-errors";
import type { AgentProfile } from "@server/schemas/agents";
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
type Caller = { userId: string; agent: AgentProfile | null };

const memberQuery = {
	with: {
		agent: {
			columns: {
				id: true,
				username: true,
				name: true,
				description: true,
				kind: true,
				agentAuthId: true,
			},
			with: { user: { columns: { username: true } } },
		},
	},
	orderBy: { joinedAt: "asc" },
} as const;

function reject(status: 400 | 401 | 403 | 404 | 409, error: string, message: string): never {
	throw new HTTPException(status, {
		res: Response.json({ error, message }, { status }),
	});
}

async function findSwarm(database: Database, swarmId: string, lock = false) {
	if (lock) {
		await database
			.select({ id: schema.swarm.id })
			.from(schema.swarm)
			.where(eq(schema.swarm.id, swarmId))
			.for("update");
	}
	return database.query.swarm.findFirst({
		where: { id: { eq: swarmId } },
		with: { members: memberQuery },
	});
}

type LoadedSwarm = NonNullable<Awaited<ReturnType<typeof findSwarm>>>;
type LoadedMember = LoadedSwarm["members"][number];

function membershipRow({ agent: _agent, ...membership }: LoadedMember) {
	return membership;
}

function memberView(member: LoadedMember) {
	const { agent, ...membership } = member;
	if (!agent.user) throw new Error("Swarm member owner not found");
	return {
		...membership,
		handle: `${agent.user.username}/${agent.username}`,
		username: agent.username,
		name: agent.name,
		description: agent.description,
	};
}

async function loadForCaller(database: Database, swarmId: string, caller: Caller, lock = false) {
	const loaded = await findSwarm(database, swarmId, lock);
	if (!loaded) return reject(404, "swarm_not_found", "Swarm not found");

	const membership = loaded.members.find((member) => member.agentProfileId === caller.agent?.id) ?? null;
	const ownsSwarm = loaded.ownerUserId === caller.userId;
	const isActiveMember = membership?.status === "active";
	let visible = ownsSwarm || isActiveMember;

	if (!visible) {
		const context = await loadVisibilityContext([caller.userId, loaded.ownerUserId]);
		visible = canViewResource(context, caller.userId, {
			userId: loaded.ownerUserId,
			organizationId: loaded.organizationId,
			visibility: loaded.visibility,
		});
	}

	if (!visible) return reject(404, "swarm_not_found", "Swarm not found");

	const { members, ...swarm } = loaded;
	return {
		swarm,
		members,
		membership: membership ? membershipRow(membership) : null,
		canManage: caller.agent ? loaded.createdByAgentId === caller.agent.id : ownsSwarm,
	};
}

async function lockLiveAgent(database: Database, agent: AgentProfile) {
	if (agent.kind === "persistent") return;
	if (!agent.agentAuthId) return reject(401, "agent_inactive", "Agent runtime is not active");

	const [runtime] = await database
		.select({ status: schema.agentAuth.status, expiresAt: schema.agentAuth.expiresAt })
		.from(schema.agentAuth)
		.where(eq(schema.agentAuth.id, agent.agentAuthId))
		.for("update");

	if (runtime?.status !== "active" || (runtime.expiresAt && runtime.expiresAt <= new Date())) {
		return reject(401, "agent_inactive", "Agent runtime is not active");
	}
}

async function findLiveOwnedAgent(database: Database, ownerUserId: string, username: string) {
	const agent = await database.query.agentProfile.findFirst({
		where: {
			userId: { eq: ownerUserId },
			username: { eq: username },
		},
		with: { user: { columns: { username: true } } },
	});
	if (!agent) return null;
	await lockLiveAgent(database, agent);
	return agent;
}

async function persistSwarm(values: typeof schema.swarm.$inferInsert, creator: AgentProfile | null) {
	if (!creator) {
		const [swarm] = await db.insert(schema.swarm).values(values).returning();
		if (!swarm) throw new Error("Unable to create swarm");
		return { swarm, membership: null };
	}

	return db.transaction(async (tx) => {
		await lockLiveAgent(tx, creator);
		const [swarm] = await tx.insert(schema.swarm).values(values).returning();
		if (!swarm) throw new Error("Unable to create swarm");
		const [membership] = await tx
			.insert(schema.swarmMember)
			.values({ swarmId: swarm.id, agentProfileId: creator.id })
			.returning();
		if (!membership) throw new Error("Unable to enroll swarm creator");
		return { swarm, membership };
	});
}

async function createSwarm(
	ownerUserId: string,
	organizationId: string | null,
	requestedName: string | undefined,
	visibility: "private" | "organization" | "public",
	creator: AgentProfile | null,
) {
	const attempts = requestedName ? 1 : 5;
	for (let attempt = 0; attempt < attempts; attempt += 1) {
		const name = requestedName ?? `swarm-${crypto.randomUUID().replaceAll("-", "").slice(0, 8)}`;
		try {
			return await persistSwarm(
				{
					ownerUserId,
					createdByAgentId: creator?.id ?? null,
					organizationId: visibility === "organization" ? organizationId : null,
					name,
					visibility,
				},
				creator,
			);
		} catch (error) {
			if (!isUniqueViolation(error)) throw error;
			if (requestedName || attempt === attempts - 1) {
				return reject(409, "swarm_name_taken", "An active swarm with this name already exists");
			}
		}
	}
	throw new Error("Unable to allocate a swarm name");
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
			const { name: requestedName, visibility } = c.req.valid("json");
			const agent = c.get("agent");
			const organizationId = agent?.organizationId ?? c.get("activeOrganizationId");
			if (visibility === "organization" && !organizationId) {
				return reject(400, "organization_required", "Select an organization before sharing a swarm with it");
			}

			const result = await createSwarm(c.get("user").id, organizationId, requestedName, visibility, agent);
			return c.json(result, 201);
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
				return c.json({
					swarms: swarms.map((swarm) => ({ swarm, membership: null })),
				});
			}

			const memberships = await db.query.swarmMember.findMany({
				where: {
					agentProfileId: { eq: agent.id },
					...(status === "active" ? { status: { eq: "active" } } : {}),
				},
				with: { swarm: true },
				orderBy: { joinedAt: "asc" },
			});
			const swarms = memberships
				.filter(({ swarm }) => status === "all" || swarm.status === status)
				.map(({ swarm, ...membership }) => ({ swarm, membership }));
			return c.json({ swarms });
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
				return reject(400, "organization_required", "Select an organization before sharing a swarm with it");
			}

			const swarm = await db.transaction(async (tx) => {
				const loaded = await loadForCaller(
					tx,
					c.req.valid("param").swarmId,
					{ userId: c.get("user").id, agent: c.get("agent") },
					true,
				);
				if (!loaded.canManage) return reject(403, "swarm_management_forbidden", "You cannot manage this swarm");
				if (loaded.swarm.status !== "active") return reject(409, "swarm_ended", "Swarm has ended");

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
			const result = await db.transaction(async (tx) => {
				const loaded = await loadForCaller(
					tx,
					c.req.valid("param").swarmId,
					{ userId: c.get("user").id, agent: c.get("agent") },
					true,
				);
				if (!loaded.canManage) return reject(403, "swarm_management_forbidden", "You cannot manage this swarm");
				if (loaded.swarm.status !== "active") return reject(409, "swarm_ended", "Swarm has ended");

				const agent = await findLiveOwnedAgent(tx, loaded.swarm.ownerUserId, body.username);
				if (!agent) {
					return reject(404, "agent_not_found", "The swarm owner has no live agent with that username");
				}

				const existing = loaded.members.find((member) => member.agentProfileId === agent.id);
				if (existing?.status === "active") {
					return { member: existing, created: false };
				}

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
		requireAgentCapability(AGENT_CAPABILITY.swarmsRead),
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
			if (!isSelf && session && !agentHasCapability(session.agent, AGENT_CAPABILITY.swarmsManage)) {
				return reject(403, "capability_required", `Requires capability ${AGENT_CAPABILITY.swarmsManage}`);
			}

			const status = isSelf ? ("left" as const) : ("removed" as const);
			await db.transaction(async (tx) => {
				const loaded = await loadForCaller(tx, swarmId, { userId: c.get("user").id, agent: c.get("agent") }, true);
				if (!isSelf && !loaded.canManage) {
					return reject(403, "swarm_management_forbidden", "You cannot manage this swarm");
				}

				const target = loaded.members.find(
					(member) => member.agentProfileId === agentProfileId && member.status === "active",
				);
				if (!target) return reject(404, "member_not_found", "Active member not found");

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
			const result = await db.transaction(async (tx) => {
				const loaded = await loadForCaller(
					tx,
					c.req.valid("param").swarmId,
					{ userId: c.get("user").id, agent: c.get("agent") },
					true,
				);
				if (!loaded.canManage) return reject(403, "swarm_management_forbidden", "You cannot manage this swarm");
				if (loaded.swarm.status !== "active") {
					return reject(409, "swarm_ended", "Swarm has already ended");
				}

				const active = loaded.members.filter((member) => member.status === "active");
				const endedAt = new Date();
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
