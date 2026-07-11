import "dotenv/config";
import { sValidator } from "@hono/standard-validator";
import { and, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { db } from "@/db";
import * as schema from "@/db/schema";
import {
	canManageAgent,
	getOwnerHandle,
	getUserScopes,
	listManagedAgentUserIds,
	resolveAgentOwner,
	resolveAgentOwnersMap,
} from "@/lib/agent-ownership";
import { activeCapabilityNames } from "@/lib/agent-runtime-helpers";
import { callAuth, getPendingRuntime, readAuthJson, validateCapabilityList } from "@/lib/agent-runtimes";
import type { AuthenticatedAuthType } from "@/lib/auth";
import { agentSessionHasCapability, requireAuth } from "@/lib/auth";
import { isYelloAgentCapability } from "@/lib/capabilities";
import { validationHook } from "@/lib/validators";
import {
	AgentRuntimeRegisterBody,
	ApproveAgentRuntimeBody,
	DenyAgentRuntimeBody,
	PendingAgentRuntimeQuery,
	RuntimeAgentParam,
	RuntimeLinkParam,
} from "@/schemas/agent-runtimes";

function profileCapabilityContext(callerUserId: string, targetAgentUserId: string, grantableCapabilities?: string[]) {
	const isSelf = callerUserId === targetAgentUserId;
	return {
		scope: isSelf ? "self" : "owner",
		agentUserId: callerUserId,
		targetUserId: targetAgentUserId,
		isSelf,
		...(grantableCapabilities ? { grantableCapabilities } : {}),
	};
}

async function readAgentUser(agentUserId: string) {
	const [agent] = await db
		.select({
			userId: schema.user.id,
			name: schema.user.name,
			username: schema.user.username,
			role: schema.user.role,
		})
		.from(schema.user)
		.where(eq(schema.user.id, agentUserId))
		.limit(1);
	return agent?.role === "agent" ? agent : null;
}

const app = new Hono<{ Variables: AuthenticatedAuthType }>()
	.post("/register", sValidator("json", AgentRuntimeRegisterBody, validationHook), async (c) => {
		const body = c.req.valid("json");
		const capabilities = body.capabilities ?? [];
		const unknown = validateCapabilityList(capabilities);
		if (unknown) {
			return c.json({ error: "Unknown capabilities requested", invalidCapabilities: unknown }, 400);
		}

		const res = await callAuth(
			"/agent/register",
			{
				method: "POST",
				headers: {
					"content-type": "application/json",
					authorization: c.req.header("authorization") ?? "",
				},
				body: JSON.stringify({
					...body,
					capabilities,
					mode: "delegated",
					preferred_method: "device_authorization",
					force_approval: true,
				}),
			},
			c.req.raw.headers,
			c.req.url,
		);
		const json = await readAuthJson(res);
		return c.json(json, res.status as 200);
	})

	.use("*", requireAuth)

	.get("/current", async (c) => {
		const agentSession = c.get("agentSession");
		if (!agentSession) {
			return c.json({ error: "Agent runtime credentials are required" }, 401);
		}

		const [link] = await db
			.select({
				runtimeLinkId: schema.agentRuntimeLink.id,
				authAgentId: schema.agentRuntimeLink.authAgentId,
				authHostId: schema.agentRuntimeLink.authHostId,
				yelloAgentUserId: schema.agentRuntimeLink.yelloAgentUserId,
			})
			.from(schema.agentRuntimeLink)
			.where(
				and(
					eq(schema.agentRuntimeLink.authAgentId, agentSession.agent.id),
					eq(schema.agentRuntimeLink.status, "active"),
				),
			)
			.limit(1);

		if (!link) {
			return c.json({ error: "Active runtime link not found" }, 404);
		}

		const owner = await resolveAgentOwner(link.yelloAgentUserId);
		if (!owner) {
			return c.json({ error: "Agent owner not found" }, 404);
		}

		const grants = await db
			.select({
				capability: schema.agentCapabilityGrant.capability,
				expiresAt: schema.agentCapabilityGrant.expiresAt,
			})
			.from(schema.agentCapabilityGrant)
			.where(
				and(
					eq(schema.agentCapabilityGrant.agentId, agentSession.agent.id),
					eq(schema.agentCapabilityGrant.status, "active"),
				),
			);
		return c.json({
			runtimeLinkId: link.runtimeLinkId,
			authAgentId: link.authAgentId,
			authHostId: link.authHostId,
			yelloAgentUserId: link.yelloAgentUserId,
			owner,
			ownerHandle: getOwnerHandle(owner),
			grantedCapabilities: activeCapabilityNames(grants).filter(isYelloAgentCapability),
		});
	})

	.get("/pending", sValidator("query", PendingAgentRuntimeQuery, validationHook), async (c) => {
		const user = c.get("user");
		const { authAgentId } = c.req.valid("query");
		const pending = await getPendingRuntime(authAgentId);

		if (!pending) {
			return c.json({ error: "Pending runtime request not found" }, 404);
		}
		if (user.role === "agent") {
			return c.json({ error: "Only humans can approve agent runtimes" }, 403);
		}

		const manageableAgentIds = await listManagedAgentUserIds(user.id);
		const creatableScopes = (await getUserScopes(user.id)).filter(
			(scope) => scope.type === "personal" || scope.canManage,
		);

		const [agents, owners] = await Promise.all([
			db
				.select({
					userId: schema.user.id,
					name: schema.user.name,
					username: schema.user.username,
				})
				.from(schema.user)
				.where(and(inArray(schema.user.id, manageableAgentIds), eq(schema.user.role, "agent"))),
			resolveAgentOwnersMap(manageableAgentIds),
		]);

		return c.json({
			runtime: pending.runtime,
			capabilities: pending.capabilities,
			requestedCapabilities: [...pending.requestedCapabilities],
			creatableScopes,
			manageableAgents: agents.map((agent) => ({
				userId: agent.userId,
				name: agent.name,
				username: agent.username,
				ownerHandle: owners[agent.userId] ? getOwnerHandle(owners[agent.userId]) : null,
			})),
		});
	})

	.post("/approve", sValidator("json", ApproveAgentRuntimeBody, validationHook), async (c) => {
		const user = c.get("user");
		const body = c.req.valid("json");
		const unknown = validateCapabilityList(body.capabilities);
		if (unknown) {
			return c.json(
				{ error: "Unknown capabilities requested", invalidCapabilities: unknown, canRollbackNewAgent: true },
				400,
			);
		}

		const pending = await getPendingRuntime(body.authAgentId);
		if (!pending) {
			return c.json({ error: "Pending runtime request not found", canRollbackNewAgent: true }, 404);
		}

		const approvedSet = new Set(body.capabilities);
		if (body.capabilities.some((capability) => !pending.requestedCapabilities.has(capability))) {
			return c.json(
				{ error: "Approved capabilities must be a subset of requested capabilities", canRollbackNewAgent: true },
				400,
			);
		}

		const agent = await readAgentUser(body.yelloAgentUserId);
		if (!agent) {
			return c.json({ error: "Selected Yello identity is not an agent", canRollbackNewAgent: true }, 400);
		}
		if (!(await canManageAgent(user.id, body.yelloAgentUserId))) {
			return c.json({ error: "Only the agent's owner can approve this runtime", canRollbackNewAgent: true }, 403);
		}
		if (
			c.get("agentSession") &&
			!agentSessionHasCapability(
				c.get("agentSession"),
				"profile:update",
				profileCapabilityContext(user.id, body.yelloAgentUserId, body.capabilities),
			)
		) {
			return c.json(
				{ error: "Agent runtime grant cannot approve the requested capabilities", canRollbackNewAgent: true },
				403,
			);
		}

		const [existingLink] = await db
			.select({ id: schema.agentRuntimeLink.id })
			.from(schema.agentRuntimeLink)
			.where(
				and(
					eq(schema.agentRuntimeLink.authAgentId, body.authAgentId),
					eq(schema.agentRuntimeLink.status, "active"),
				),
			)
			.limit(1);

		if (existingLink) {
			return c.json({ error: "Runtime is already linked to a Yello agent", canRollbackNewAgent: true }, 409);
		}

		const approvalRes = await callAuth(
			"/agent/approve-capability",
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					approval_id: pending.approvalId,
					user_code: body.userCode,
					action: "approve",
					capabilities: [...approvedSet],
				}),
			},
			c.req.raw.headers,
			c.req.url,
		);
		const approvalJson = await readAuthJson(approvalRes);
		if (!approvalRes.ok) {
			return c.json({ ...approvalJson, canRollbackNewAgent: true }, approvalRes.status as 400);
		}
		if (typeof approvalJson.error === "string") {
			return c.json({ ...approvalJson, canRollbackNewAgent: true }, 400);
		}

		const now = new Date();
		await db.transaction(async (tx) => {
			await tx
				.update(schema.agentCapabilityGrant)
				.set({ status: "active", grantedBy: user.id, updatedAt: now })
				.where(
					and(
						eq(schema.agentCapabilityGrant.agentId, body.authAgentId),
						inArray(schema.agentCapabilityGrant.capability, [...approvedSet]),
					),
				);
			const deniedCapabilities = [...pending.requestedCapabilities].filter(
				(capability) => !approvedSet.has(capability),
			);
			if (deniedCapabilities.length > 0) {
				await tx
					.update(schema.agentCapabilityGrant)
					.set({ status: "denied", deniedBy: user.id, updatedAt: now })
					.where(
						and(
							eq(schema.agentCapabilityGrant.agentId, body.authAgentId),
							inArray(schema.agentCapabilityGrant.capability, deniedCapabilities),
						),
					);
			}
			await tx
				.update(schema.approvalRequest)
				.set({ status: "approved", userId: user.id, updatedAt: now })
				.where(eq(schema.approvalRequest.id, pending.approvalId));
			await tx
				.update(schema.agent)
				.set({ status: "active", userId: user.id, activatedAt: now, updatedAt: now })
				.where(eq(schema.agent.id, body.authAgentId));
		});

		const [link] = await db
			.insert(schema.agentRuntimeLink)
			.values({
				id: crypto.randomUUID(),
				yelloAgentUserId: body.yelloAgentUserId,
				authAgentId: body.authAgentId,
				authHostId: pending.runtime.authHostId,
				approvedByUserId: user.id,
				status: "active",
				createdAt: new Date(),
			})
			.returning();

		return c.json({ ...approvalJson, runtimeLinkId: link.id });
	})

	.post("/deny", sValidator("json", DenyAgentRuntimeBody, validationHook), async (c) => {
		const user = c.get("user");
		const body = c.req.valid("json");
		const pending = await getPendingRuntime(body.authAgentId);
		if (!pending) {
			return c.json({ error: "Pending runtime request not found" }, 404);
		}

		const targetAgentIds = body.yelloAgentUserId ? [body.yelloAgentUserId] : await listManagedAgentUserIds(user.id);
		if (body.yelloAgentUserId) {
			const agent = await readAgentUser(body.yelloAgentUserId);
			if (!agent) {
				return c.json({ error: "Selected Yello identity is not an agent" }, 400);
			}
		}
		const canDeny = await Promise.all(targetAgentIds.map((agentUserId) => canManageAgent(user.id, agentUserId)));
		const canCreateFirstAgent =
			user.role !== "agent" &&
			targetAgentIds.length === 0 &&
			(await getUserScopes(user.id)).some((scope) => scope.type === "personal" || scope.canManage);
		if (!canCreateFirstAgent && !canDeny.some(Boolean)) {
			return c.json({ error: "Only the agent's owner can deny this runtime" }, 403);
		}
		if (
			c.get("agentSession") &&
			!targetAgentIds.some((agentUserId) =>
				agentSessionHasCapability(
					c.get("agentSession"),
					"profile:update",
					profileCapabilityContext(user.id, agentUserId),
				),
			)
		) {
			return c.json({ error: "Agent runtime requires profile:update" }, 403);
		}

		const denialRes = await callAuth(
			"/agent/approve-capability",
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					agent_id: body.authAgentId,
					user_code: body.userCode,
					action: "deny",
					reason: body.reason,
				}),
			},
			c.req.raw.headers,
			c.req.url,
		);
		const denialJson = await readAuthJson(denialRes);
		return c.json(denialJson, denialRes.status as 200);
	})

	.get("/by-agent/:agentUserId", sValidator("param", RuntimeAgentParam, validationHook), async (c) => {
		const caller = c.get("user");
		const { agentUserId } = c.req.valid("param");
		const agent = await readAgentUser(agentUserId);

		if (!agent) {
			return c.json({ error: "Agent not found" }, 404);
		}
		if (caller.id !== agentUserId && !(await canManageAgent(caller.id, agentUserId))) {
			return c.json({ error: "You do not have permission to view runtimes for this agent" }, 403);
		}
		if (
			c.get("agentSession") &&
			!agentSessionHasCapability(
				c.get("agentSession"),
				"profile:read",
				profileCapabilityContext(caller.id, agentUserId),
			)
		) {
			return c.json({ error: "Agent runtime requires profile:read" }, 403);
		}

		const rows = await db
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
			.where(eq(schema.agentRuntimeLink.yelloAgentUserId, agentUserId));

		const agentIds = rows.map((row) => row.authAgentId);
		const grants =
			agentIds.length > 0
				? await db
						.select({
							agentId: schema.agentCapabilityGrant.agentId,
							capability: schema.agentCapabilityGrant.capability,
							status: schema.agentCapabilityGrant.status,
						})
						.from(schema.agentCapabilityGrant)
						.where(inArray(schema.agentCapabilityGrant.agentId, agentIds))
				: [];

		return c.json(
			rows.map((row) => ({
				...row,
				createdAt: row.createdAt.toISOString(),
				revokedAt: row.revokedAt?.toISOString() ?? null,
				lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
				capabilities: grants
					.filter((grant) => grant.agentId === row.authAgentId && isYelloAgentCapability(grant.capability))
					.map(({ capability, status }) => ({ capability, status })),
			})),
		);
	})

	.delete("/:runtimeLinkId", sValidator("param", RuntimeLinkParam, validationHook), async (c) => {
		const caller = c.get("user");
		const { runtimeLinkId } = c.req.valid("param");
		const [link] = await db
			.select({
				id: schema.agentRuntimeLink.id,
				yelloAgentUserId: schema.agentRuntimeLink.yelloAgentUserId,
				authAgentId: schema.agentRuntimeLink.authAgentId,
				status: schema.agentRuntimeLink.status,
			})
			.from(schema.agentRuntimeLink)
			.where(eq(schema.agentRuntimeLink.id, runtimeLinkId))
			.limit(1);

		if (!link) {
			return c.json({ error: "Runtime link not found" }, 404);
		}
		if (!(await canManageAgent(caller.id, link.yelloAgentUserId))) {
			return c.json({ error: "Only the agent's owner can revoke this runtime" }, 403);
		}
		if (
			c.get("agentSession") &&
			!agentSessionHasCapability(
				c.get("agentSession"),
				"profile:update",
				profileCapabilityContext(caller.id, link.yelloAgentUserId),
			)
		) {
			return c.json({ error: "Agent runtime requires profile:update" }, 403);
		}
		if (link.status !== "active") {
			return c.json({ revoked: true });
		}

		const revokedAt = new Date();
		await db.transaction(async (tx) => {
			await tx
				.update(schema.agentRuntimeLink)
				.set({ status: "revoked", revokedAt })
				.where(eq(schema.agentRuntimeLink.id, runtimeLinkId));
			await tx
				.update(schema.agent)
				.set({ status: "revoked", publicKey: "", kid: null, updatedAt: revokedAt })
				.where(eq(schema.agent.id, link.authAgentId));
			await tx
				.update(schema.agentCapabilityGrant)
				.set({ status: "revoked", updatedAt: revokedAt })
				.where(eq(schema.agentCapabilityGrant.agentId, link.authAgentId));
		});

		return c.json({ revoked: true });
	});

export default app;
