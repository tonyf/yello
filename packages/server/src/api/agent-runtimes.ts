import "dotenv/config";
import { sValidator } from "@hono/standard-validator";
import { and, desc, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { db } from "@/db";
import * as schema from "@/db/schema";
import type { AuthenticatedAuthType } from "@/lib/auth";
import { auth, requireAuth, YELLO_AGENT_CAPABILITY_SET } from "@/lib/auth";
import { validationHook } from "@/lib/validators";
import {
	AgentRuntimeRegisterBody,
	ApproveAgentRuntimeBody,
	DenyAgentRuntimeBody,
	PendingAgentRuntimeQuery,
} from "@/schemas/agent-runtimes";
import { IdParam } from "@/schemas/common";
import { requireHumanUser } from "@/utils/auth";

async function getManageableAgent(callerUserId: string, yelloAgentUserId: string) {
	const [agentMember] = await db
		.select({
			memberId: schema.member.id,
			organizationId: schema.member.organizationId,
			userId: schema.member.userId,
			name: schema.user.name,
			username: schema.user.username,
			organizationName: schema.organization.name,
		})
		.from(schema.member)
		.innerJoin(schema.user, eq(schema.user.id, schema.member.userId))
		.innerJoin(schema.organization, eq(schema.organization.id, schema.member.organizationId))
		.where(and(eq(schema.member.userId, yelloAgentUserId), eq(schema.member.role, "agent")))
		.limit(1);

	if (!agentMember) return null;

	const humanMembership = await requireHumanUser(callerUserId, agentMember.organizationId);
	if (!humanMembership) return null;

	return agentMember;
}

function validCapabilities(capabilities: string[]) {
	return capabilities.every((capability) => YELLO_AGENT_CAPABILITY_SET.has(capability));
}

const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.post("/register", sValidator("json", AgentRuntimeRegisterBody, validationHook), async (c) => {
		const body = c.req.valid("json");

		if (body.capabilities && !validCapabilities(body.capabilities)) {
			return c.json({ error: "One or more capabilities are not supported by Yello" }, 400);
		}

		const registration = await auth.api.register({
			headers: c.req.raw.headers,
			body: {
				...body,
				mode: "delegated",
				preferred_method: "device_authorization",
				force_approval: true,
			},
		});

		return c.json(registration);
	})

	.use("*", requireAuth)

	.get("/pending", sValidator("query", PendingAgentRuntimeQuery, validationHook), async (c) => {
		const { authAgentId } = c.req.valid("query");
		const caller = c.get("user");

		if (c.get("agentSession")) {
			return c.json({ error: "Agent runtimes cannot approve runtimes" }, 403);
		}

		const [runtimeAgent] = await db
			.select({
				authAgentId: schema.agent.id,
				name: schema.agent.name,
				status: schema.agent.status,
				mode: schema.agent.mode,
				authHostId: schema.agent.hostId,
				hostName: schema.agentHost.name,
				hostStatus: schema.agentHost.status,
			})
			.from(schema.agent)
			.innerJoin(schema.agentHost, eq(schema.agentHost.id, schema.agent.hostId))
			.where(eq(schema.agent.id, authAgentId))
			.limit(1);

		if (!runtimeAgent) {
			return c.json({ error: "Agent runtime not found" }, 404);
		}

		const grants = await db
			.select({
				id: schema.agentCapabilityGrant.id,
				capability: schema.agentCapabilityGrant.capability,
				status: schema.agentCapabilityGrant.status,
				reason: schema.agentCapabilityGrant.reason,
				constraints: schema.agentCapabilityGrant.constraints,
			})
			.from(schema.agentCapabilityGrant)
			.where(eq(schema.agentCapabilityGrant.agentId, authAgentId));

		const callerMemberships = await db
			.select({
				organizationId: schema.member.organizationId,
				role: schema.member.role,
			})
			.from(schema.member)
			.where(eq(schema.member.userId, caller.id));

		const orgIds = callerMemberships
			.filter((membership) => membership.role !== "agent")
			.map((membership) => membership.organizationId);

		let manageableAgents: {
			memberId: string;
			userId: string;
			name: string;
			username: string | null;
			organizationId: string;
			organizationName: string;
		}[] = [];

		if (orgIds.length > 0) {
			manageableAgents = await db
				.select({
					memberId: schema.member.id,
					userId: schema.member.userId,
					name: schema.user.name,
					username: schema.user.username,
					organizationId: schema.member.organizationId,
					organizationName: schema.organization.name,
				})
				.from(schema.member)
				.innerJoin(schema.user, eq(schema.user.id, schema.member.userId))
				.innerJoin(schema.organization, eq(schema.organization.id, schema.member.organizationId))
				.where(and(inArray(schema.member.organizationId, orgIds), eq(schema.member.role, "agent")))
				.orderBy(schema.user.name);
		}

		return c.json({
			runtime: runtimeAgent,
			capabilities: grants,
			manageableAgents,
		});
	})

	.post("/approve", sValidator("json", ApproveAgentRuntimeBody, validationHook), async (c) => {
		const caller = c.get("user");
		const { authAgentId, userCode, yelloAgentUserId, capabilities } = c.req.valid("json");

		if (c.get("agentSession")) {
			return c.json({ error: "Agent runtimes cannot approve runtimes" }, 403);
		}

		if (!validCapabilities(capabilities)) {
			return c.json({ error: "One or more capabilities are not supported by Yello" }, 400);
		}

		const selectedAgent = await getManageableAgent(caller.id, yelloAgentUserId);
		if (!selectedAgent) {
			return c.json({ error: "You do not have permission to bind this agent" }, 403);
		}

		const [runtimeAgent] = await db
			.select({
				id: schema.agent.id,
				hostId: schema.agent.hostId,
				status: schema.agent.status,
			})
			.from(schema.agent)
			.where(eq(schema.agent.id, authAgentId))
			.limit(1);

		if (!runtimeAgent) {
			return c.json({ error: "Agent runtime not found" }, 404);
		}

		const [existingActiveLink] = await db
			.select({ id: schema.agentRuntimeLink.id })
			.from(schema.agentRuntimeLink)
			.where(and(eq(schema.agentRuntimeLink.authAgentId, authAgentId), eq(schema.agentRuntimeLink.status, "active")))
			.limit(1);

		if (existingActiveLink) {
			return c.json({ error: "Agent runtime is already linked" }, 409);
		}

		const approval = await auth.api.approveCapability({
			headers: c.req.raw.headers,
			body: {
				agent_id: authAgentId,
				user_code: userCode,
				action: "approve",
				capabilities,
			},
		});

		if (approval && typeof approval === "object" && "error" in approval) {
			return c.json(approval, 403);
		}

		const [link] = await db
			.insert(schema.agentRuntimeLink)
			.values({
				id: crypto.randomUUID(),
				organizationId: selectedAgent.organizationId,
				yelloAgentUserId,
				authAgentId,
				authHostId: runtimeAgent.hostId,
				approvedByUserId: caller.id,
				status: "active",
				createdAt: new Date(),
			})
			.returning();

		return c.json({
			approved: true,
			link,
		});
	})

	.post("/deny", sValidator("json", DenyAgentRuntimeBody, validationHook), async (c) => {
		const caller = c.get("user");
		const { authAgentId, userCode, reason } = c.req.valid("json");

		if (c.get("agentSession")) {
			return c.json({ error: "Agent runtimes cannot deny runtimes" }, 403);
		}

		const [runtimeAgent] = await db
			.select({ id: schema.agent.id, userId: schema.agent.userId })
			.from(schema.agent)
			.where(eq(schema.agent.id, authAgentId))
			.limit(1);

		if (!runtimeAgent) {
			return c.json({ error: "Agent runtime not found" }, 404);
		}

		if (runtimeAgent.userId && runtimeAgent.userId !== caller.id) {
			return c.json({ error: "You do not have permission to deny this runtime" }, 403);
		}

		const denial = await auth.api.approveCapability({
			headers: c.req.raw.headers,
			body: {
				agent_id: authAgentId,
				user_code: userCode,
				action: "deny",
				reason,
			},
		});

		if (denial && typeof denial === "object" && "error" in denial) {
			return c.json(denial, 403);
		}

		return c.json({ denied: true });
	})

	.get("/by-agent/:id", sValidator("param", IdParam, validationHook), async (c) => {
		const { id: memberId } = c.req.valid("param");
		const caller = c.get("user");

		const [agentMember] = await db
			.select({
				userId: schema.member.userId,
				organizationId: schema.member.organizationId,
			})
			.from(schema.member)
			.where(and(eq(schema.member.id, memberId), eq(schema.member.role, "agent")))
			.limit(1);

		if (!agentMember) {
			return c.json({ error: "Agent not found" }, 404);
		}

		if (!(await requireHumanUser(caller.id, agentMember.organizationId))) {
			return c.json({ error: "Only human org members can view runtimes" }, 403);
		}

		const runtimes = await db
			.select({
				id: schema.agentRuntimeLink.id,
				status: schema.agentRuntimeLink.status,
				createdAt: schema.agentRuntimeLink.createdAt,
				revokedAt: schema.agentRuntimeLink.revokedAt,
				authAgentId: schema.agentRuntimeLink.authAgentId,
				authHostId: schema.agentRuntimeLink.authHostId,
				runtimeName: schema.agent.name,
				runtimeStatus: schema.agent.status,
				runtimeMode: schema.agent.mode,
				lastUsedAt: schema.agent.lastUsedAt,
				hostName: schema.agentHost.name,
			})
			.from(schema.agentRuntimeLink)
			.innerJoin(schema.agent, eq(schema.agent.id, schema.agentRuntimeLink.authAgentId))
			.innerJoin(schema.agentHost, eq(schema.agentHost.id, schema.agentRuntimeLink.authHostId))
			.where(eq(schema.agentRuntimeLink.yelloAgentUserId, agentMember.userId))
			.orderBy(desc(schema.agentRuntimeLink.createdAt));

		const authAgentIds = runtimes.map((runtime) => runtime.authAgentId);
		const grants =
			authAgentIds.length > 0
				? await db
						.select({
							agentId: schema.agentCapabilityGrant.agentId,
							capability: schema.agentCapabilityGrant.capability,
							status: schema.agentCapabilityGrant.status,
						})
						.from(schema.agentCapabilityGrant)
						.where(inArray(schema.agentCapabilityGrant.agentId, authAgentIds))
				: [];

		return c.json(
			runtimes.map((runtime) => ({
				...runtime,
				createdAt: runtime.createdAt.toISOString(),
				revokedAt: runtime.revokedAt?.toISOString() ?? null,
				lastUsedAt: runtime.lastUsedAt?.toISOString() ?? null,
				capabilities: grants
					.filter((grant) => grant.agentId === runtime.authAgentId)
					.map((grant) => ({ capability: grant.capability, status: grant.status })),
			})),
		);
	})

	.delete("/:id", sValidator("param", IdParam, validationHook), async (c) => {
		const { id } = c.req.valid("param");
		const caller = c.get("user");

		const [link] = await db
			.select({
				id: schema.agentRuntimeLink.id,
				organizationId: schema.agentRuntimeLink.organizationId,
				authAgentId: schema.agentRuntimeLink.authAgentId,
				status: schema.agentRuntimeLink.status,
			})
			.from(schema.agentRuntimeLink)
			.where(eq(schema.agentRuntimeLink.id, id))
			.limit(1);

		if (!link) {
			return c.json({ error: "Runtime link not found" }, 404);
		}

		if (!(await requireHumanUser(caller.id, link.organizationId))) {
			return c.json({ error: "Only human org members can revoke runtimes" }, 403);
		}

		if (link.status === "revoked") {
			return c.json({ revoked: true });
		}

		const now = new Date();
		await db
			.update(schema.agent)
			.set({ status: "revoked", publicKey: "", kid: null, updatedAt: now })
			.where(eq(schema.agent.id, link.authAgentId));
		await db
			.update(schema.agentCapabilityGrant)
			.set({ status: "revoked", updatedAt: now })
			.where(eq(schema.agentCapabilityGrant.agentId, link.authAgentId));
		await db
			.update(schema.agentRuntimeLink)
			.set({ status: "revoked", revokedAt: now })
			.where(eq(schema.agentRuntimeLink.id, id));

		return c.json({ revoked: true });
	});

export default app;
