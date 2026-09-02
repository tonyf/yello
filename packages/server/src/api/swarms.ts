import { AGENT_CAPABILITY } from "@server/features/agents/capabilities";
import type { AuthenticatedAuthType } from "@server/features/auth";
import { agentHasCapability, requireAgentCapability, requireAuth } from "@server/features/auth";
import {
	canManageSwarm,
	createSwarm,
	endSwarm,
	enrollSwarmMember,
	findSwarmMember,
	listSwarmMembers,
	loadSwarmForCaller,
	removeSwarmMember,
	swarmsForAgent,
	swarmsForOwner,
	toMembership,
} from "@server/features/swarms/swarms";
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
	SwarmMembersResponse,
	SwarmSummary,
} from "@server/schemas/swarms";
import { Hono } from "hono";
import { describeRoute, resolver, validator } from "hono-openapi";

/**
 * Swarms group agents under one owner so members can find and message each
 * other. Humans act as owners; agents act through their membership.
 */
const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.use("*", requireAuth)

	.post(
		"/",
		requireAgentCapability(AGENT_CAPABILITY.swarmsManage),
		describeRoute({
			description: "Create a swarm. An agent caller is enrolled as its orchestrator.",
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
			const user = c.get("user");
			const body = c.req.valid("json");
			const result = await createSwarm({ ownerUserId: user.id, name: body.name, creator: c.get("agent") });
			if (!result.ok) return c.json({ error: result.error, message: result.message }, result.status);
			return c.json(
				{ swarm: result.swarm, membership: result.membership ? toMembership(result.membership) : null },
				201,
			);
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
					description: "Swarms",
					content: { "application/json": { schema: resolver(SwarmListResponse) } },
				},
			},
		}),
		validator("query", SwarmListQuery),
		async (c) => {
			const user = c.get("user");
			const agent = c.get("agent");
			const { status } = c.req.valid("query");
			const rows = agent ? await swarmsForAgent(agent.id, status) : await swarmsForOwner(user.id, status);
			return c.json(
				{
					swarms: rows.map(({ swarm, membership }) => ({
						swarm,
						membership: membership ? toMembership(membership) : null,
					})),
				},
				200,
			);
		},
	)

	.get(
		"/:swarmId",
		requireAgentCapability(AGENT_CAPABILITY.swarmsRead),
		describeRoute({
			description: "Show a swarm with its members.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Swarm",
					content: { "application/json": { schema: resolver(SwarmDetailResponse) } },
				},
			},
		}),
		validator("param", SwarmIdParams),
		async (c) => {
			const { swarmId } = c.req.valid("param");
			const loaded = await loadSwarmForCaller(swarmId, { userId: c.get("user").id, agent: c.get("agent") });
			if (!loaded.ok) return c.json({ error: loaded.error, message: loaded.message }, loaded.status);
			const members = await listSwarmMembers(loaded.swarm.id);
			return c.json(
				{
					swarm: loaded.swarm,
					membership: loaded.membership ? toMembership(loaded.membership) : null,
					members,
				},
				200,
			);
		},
	)

	.get(
		"/:swarmId/members",
		requireAgentCapability(AGENT_CAPABILITY.swarmsRead),
		describeRoute({
			description: "List the members of a swarm with their handles and roles.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Members",
					content: { "application/json": { schema: resolver(SwarmMembersResponse) } },
				},
			},
		}),
		validator("param", SwarmIdParams),
		async (c) => {
			const { swarmId } = c.req.valid("param");
			const loaded = await loadSwarmForCaller(swarmId, { userId: c.get("user").id, agent: c.get("agent") });
			if (!loaded.ok) return c.json({ error: loaded.error, message: loaded.message }, loaded.status);
			const members = await listSwarmMembers(loaded.swarm.id);
			return c.json({ swarm: loaded.swarm, members }, 200);
		},
	)

	.post(
		"/:swarmId/members",
		requireAgentCapability(AGENT_CAPABILITY.swarmsManage),
		describeRoute({
			description: "Enroll an agent the swarm owner controls. Orchestrators and the owner may enroll.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Existing member",
					content: { "application/json": { schema: resolver(SwarmMemberEnrollResponse) } },
				},
				201: {
					description: "Enrolled",
					content: { "application/json": { schema: resolver(SwarmMemberEnrollResponse) } },
				},
			},
		}),
		validator("param", SwarmIdParams),
		validator("json", SwarmMemberEnrollBody),
		async (c) => {
			const { swarmId } = c.req.valid("param");
			const body = c.req.valid("json");
			const caller = { userId: c.get("user").id, agent: c.get("agent") };
			const loaded = await loadSwarmForCaller(swarmId, caller);
			if (!loaded.ok) return c.json({ error: loaded.error, message: loaded.message }, loaded.status);
			if (!canManageSwarm(caller, loaded.membership)) {
				return c.json({ error: "not_swarm_orchestrator", message: "Only an orchestrator can enroll members" }, 403);
			}

			const enrolled = await enrollSwarmMember({
				swarm: loaded.swarm,
				agentProfileId: body.agentProfileId,
				role: body.role,
				kind: body.kind,
				createdBySwarm: false,
			});
			if (!enrolled.ok) return c.json({ error: enrolled.error, message: enrolled.message }, enrolled.status);

			const members = await listSwarmMembers(loaded.swarm.id);
			const member = members.find((entry) => entry.agentProfileId === body.agentProfileId);
			if (!member) throw new Error("Enrolled member is missing from the swarm listing");
			return c.json({ member, created: enrolled.created }, enrolled.created ? 201 : 200);
		},
	)

	.delete(
		"/:swarmId/members/:agentProfileId",
		requireAgentCapability(AGENT_CAPABILITY.swarmsRead),
		describeRoute({
			description:
				"Remove a member. A member may leave; an orchestrator or the owner may remove anyone. Swarm-created worker runtimes are revoked.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Removed",
					content: { "application/json": { schema: resolver(SwarmMemberRemoveResponse) } },
				},
			},
		}),
		validator("param", SwarmMemberParams),
		async (c) => {
			const { swarmId, agentProfileId } = c.req.valid("param");
			const caller = { userId: c.get("user").id, agent: c.get("agent") };
			const loaded = await loadSwarmForCaller(swarmId, caller);
			if (!loaded.ok) return c.json({ error: loaded.error, message: loaded.message }, loaded.status);

			const isSelf = caller.agent?.id === agentProfileId;
			if (!isSelf) {
				if (!canManageSwarm(caller, loaded.membership)) {
					return c.json(
						{ error: "not_swarm_orchestrator", message: "Only an orchestrator can remove members" },
						403,
					);
				}
				const session = c.get("agentSession");
				if (session && !agentHasCapability(session.agent, AGENT_CAPABILITY.swarmsManage)) {
					return c.json({ error: `Requires capability ${AGENT_CAPABILITY.swarmsManage}` }, 403);
				}
			}

			const target = isSelf ? loaded.membership : await findSwarmMember(loaded.swarm.id, agentProfileId);
			if (!target || target.status !== "active") {
				return c.json({ error: "member_not_found", message: "Active member not found" }, 404);
			}

			const { runtimeRevoked } = await removeSwarmMember(target, isSelf ? "left" : "removed");
			return c.json(
				{
					swarmId: loaded.swarm.id,
					agentProfileId,
					status: isSelf ? ("left" as const) : ("removed" as const),
					runtimeRevoked,
				},
				200,
			);
		},
	)

	.post(
		"/:swarmId/end",
		requireAgentCapability(AGENT_CAPABILITY.swarmsManage),
		describeRoute({
			description: "End a swarm: remove every member and revoke swarm-created worker runtimes.",
			security: [{ bearerAuth: [] }],
			responses: {
				200: {
					description: "Ended",
					content: { "application/json": { schema: resolver(SwarmEndResponse) } },
				},
			},
		}),
		validator("param", SwarmIdParams),
		async (c) => {
			const { swarmId } = c.req.valid("param");
			const caller = { userId: c.get("user").id, agent: c.get("agent") };
			const loaded = await loadSwarmForCaller(swarmId, caller);
			if (!loaded.ok) return c.json({ error: loaded.error, message: loaded.message }, loaded.status);
			if (!canManageSwarm(caller, loaded.membership)) {
				return c.json({ error: "not_swarm_orchestrator", message: "Only an orchestrator can end a swarm" }, 403);
			}
			if (loaded.swarm.status !== "active") {
				return c.json({ error: "swarm_ended", message: "Swarm has already ended" }, 409);
			}
			const ended = await endSwarm(loaded.swarm);
			return c.json(ended, 200);
		},
	);

export default app;
