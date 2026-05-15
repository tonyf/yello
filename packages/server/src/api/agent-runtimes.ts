import "dotenv/config";
import { sValidator } from "@hono/standard-validator";
import { and, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { db } from "@/db";
import * as schema from "@/db/schema";
import type { AuthenticatedAuthType } from "@/lib/auth";
import { agentSessionHasCapability, auth, requireAuth, YELLO_AGENT_CAPABILITY_SET } from "@/lib/auth";
import { validationHook } from "@/lib/validators";
import {
	AgentRuntimeRegisterBody,
	ApproveAgentRuntimeBody,
	DenyAgentRuntimeBody,
	PendingAgentRuntimeQuery,
	RuntimeLinkParam,
	RuntimeMemberParam,
} from "@/schemas/agent-runtimes";
import { requireOrgAdmin } from "@/utils/auth";

function authUrl(path: string, sourceHeaders?: Headers, sourceUrl?: string) {
	const host = sourceHeaders?.get("x-forwarded-host") ?? sourceHeaders?.get("host");
	const forwardedProto = sourceHeaders?.get("x-forwarded-proto");
	const base = (
		host
			? `${forwardedProto ?? "https"}://${host}`
			: sourceUrl
				? new URL(sourceUrl).origin
				: process.env.BETTER_AUTH_URL || "http://localhost:3000"
	).replace(/\/$/, "");
	return `${base}/api/auth${path}`;
}

async function callAuth(path: string, init: RequestInit, sourceHeaders?: Headers, sourceUrl?: string) {
	const headers = new Headers(init.headers);
	const forwardedHost = sourceHeaders?.get("x-forwarded-host") ?? sourceHeaders?.get("host");
	const forwardedProto = sourceHeaders?.get("x-forwarded-proto") ?? "https";
	if (forwardedHost) {
		headers.set("host", forwardedHost);
		headers.set("x-forwarded-host", forwardedHost);
		headers.set("x-forwarded-proto", forwardedProto);
	}
	if (sourceHeaders?.get("cookie")) headers.set("cookie", sourceHeaders.get("cookie") ?? "");
	if (sourceHeaders?.get("authorization") && !headers.has("authorization")) {
		headers.set("authorization", sourceHeaders.get("authorization") ?? "");
	}

	return auth.handler(
		new Request(authUrl(path, sourceHeaders, sourceUrl), {
			...init,
			headers,
		}),
	);
}

async function readAuthJson(res: Response) {
	const text = await res.text();
	if (!text) return {};
	try {
		return JSON.parse(text) as Record<string, unknown>;
	} catch {
		return { message: text };
	}
}

function validateCapabilityList(capabilities: string[]) {
	const unknown = capabilities.filter((capability) => !YELLO_AGENT_CAPABILITY_SET.has(capability));
	return unknown.length === 0 ? null : unknown;
}

function parseCapabilities(value: string | null | undefined) {
	return (value ?? "")
		.split(/\s+/)
		.map((capability) => capability.trim())
		.filter(Boolean);
}

async function getPendingRuntime(authAgentId: string) {
	const [runtime] = await db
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

	if (!runtime) return null;

	const [approval] = await db
		.select({
			id: schema.approvalRequest.id,
			status: schema.approvalRequest.status,
			capabilities: schema.approvalRequest.capabilities,
			expiresAt: schema.approvalRequest.expiresAt,
		})
		.from(schema.approvalRequest)
		.where(
			and(
				eq(schema.approvalRequest.agentId, authAgentId),
				eq(schema.approvalRequest.method, "device_authorization"),
				eq(schema.approvalRequest.status, "pending"),
			),
		)
		.limit(1);

	if (!approval || approval.expiresAt < new Date()) return null;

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

	const requested = new Set([...parseCapabilities(approval.capabilities), ...grants.map((grant) => grant.capability)]);

	return {
		runtime,
		capabilities: grants.filter((grant) => requested.has(grant.capability)),
		requestedCapabilities: requested,
	};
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
				yelloAgentMemberId: schema.member.id,
				organizationId: schema.organization.id,
				organizationName: schema.organization.name,
				organizationSlug: schema.organization.slug,
			})
			.from(schema.agentRuntimeLink)
			.innerJoin(schema.organization, eq(schema.organization.id, schema.agentRuntimeLink.organizationId))
			.innerJoin(
				schema.member,
				and(
					eq(schema.member.userId, schema.agentRuntimeLink.yelloAgentUserId),
					eq(schema.member.organizationId, schema.agentRuntimeLink.organizationId),
					eq(schema.member.role, "agent"),
				),
			)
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

		return c.json({
			runtimeLinkId: link.runtimeLinkId,
			authAgentId: link.authAgentId,
			authHostId: link.authHostId,
			yelloAgentUserId: link.yelloAgentUserId,
			yelloAgentMemberId: link.yelloAgentMemberId,
			organization: {
				id: link.organizationId,
				name: link.organizationName,
				slug: link.organizationSlug,
			},
			grantedCapabilities: agentSession.agent.capabilityGrants
				.filter((grant) => grant.status === "active")
				.map((grant) => grant.capability),
		});
	})

	.get("/pending", sValidator("query", PendingAgentRuntimeQuery, validationHook), async (c) => {
		const user = c.get("user");
		const { authAgentId } = c.req.valid("query");
		const pending = await getPendingRuntime(authAgentId);

		if (!pending) {
			return c.json({ error: "Pending runtime request not found" }, 404);
		}

		const adminMemberships = await db
			.select({
				organizationId: schema.member.organizationId,
				organizationName: schema.organization.name,
				organizationSlug: schema.organization.slug,
			})
			.from(schema.member)
			.innerJoin(schema.organization, eq(schema.organization.id, schema.member.organizationId))
			.where(and(eq(schema.member.userId, user.id), inArray(schema.member.role, ["owner", "admin"])));

		const orgIds = adminMemberships.map((membership) => membership.organizationId);
		if (orgIds.length === 0) {
			return c.json({ error: "No manageable agents found" }, 403);
		}

		const orgs = new Map(adminMemberships.map((membership) => [membership.organizationId, membership]));
		const agents = await db
			.select({
				memberId: schema.member.id,
				userId: schema.member.userId,
				name: schema.user.name,
				username: schema.user.username,
				organizationId: schema.member.organizationId,
			})
			.from(schema.member)
			.innerJoin(schema.user, eq(schema.user.id, schema.member.userId))
			.where(
				and(
					inArray(schema.member.organizationId, orgIds),
					eq(schema.member.role, "agent"),
					eq(schema.user.role, "agent"),
				),
			);

		return c.json({
			runtime: pending.runtime,
			capabilities: pending.capabilities,
			manageableOrganizations: adminMemberships.map((membership) => ({
				id: membership.organizationId,
				name: membership.organizationName,
				slug: membership.organizationSlug,
			})),
			manageableAgents: agents.map((agent) => ({
				...agent,
				organizationName: orgs.get(agent.organizationId)?.organizationName ?? "",
				organizationSlug: orgs.get(agent.organizationId)?.organizationSlug ?? null,
			})),
		});
	})

	.post("/approve", sValidator("json", ApproveAgentRuntimeBody, validationHook), async (c) => {
		const user = c.get("user");
		const body = c.req.valid("json");
		const unknown = validateCapabilityList(body.capabilities);
		if (unknown) {
			return c.json({ error: "Unknown capabilities requested", invalidCapabilities: unknown }, 400);
		}

		const pending = await getPendingRuntime(body.authAgentId);
		if (!pending) {
			return c.json({ error: "Pending runtime request not found" }, 404);
		}

		const approvedSet = new Set(body.capabilities);
		if (body.capabilities.some((capability) => !pending.requestedCapabilities.has(capability))) {
			return c.json({ error: "Approved capabilities must be a subset of requested capabilities" }, 400);
		}

		const [agentMember] = await db
			.select({
				memberId: schema.member.id,
				organizationId: schema.member.organizationId,
				userId: schema.member.userId,
				memberRole: schema.member.role,
				userRole: schema.user.role,
			})
			.from(schema.member)
			.innerJoin(schema.user, eq(schema.user.id, schema.member.userId))
			.where(and(eq(schema.member.userId, body.yelloAgentUserId), eq(schema.member.role, "agent")))
			.limit(1);

		if (!agentMember || agentMember.userRole !== "agent") {
			return c.json({ error: "Selected Yello identity is not an agent" }, 400);
		}

		if (!(await requireOrgAdmin(user.id, agentMember.organizationId))) {
			return c.json({ error: "Only organization admins can approve this runtime" }, 403);
		}
		if (
			c.get("agentSession") &&
			!agentSessionHasCapability(c.get("agentSession"), "profile:update", {
				organizationId: agentMember.organizationId,
				scope: "organization",
				grantableCapabilities: body.capabilities,
			})
		) {
			return c.json({ error: "Agent runtime grant cannot approve the requested capabilities" }, 403);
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
			return c.json({ error: "Runtime is already linked to a Yello agent" }, 409);
		}

		const approvalRes = await callAuth(
			"/agent/approve-capability",
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					agent_id: body.authAgentId,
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
			return c.json(approvalJson, approvalRes.status as 400);
		}

		const [link] = await db
			.insert(schema.agentRuntimeLink)
			.values({
				id: crypto.randomUUID(),
				organizationId: agentMember.organizationId,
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
		const body = c.req.valid("json");
		const pending = await getPendingRuntime(body.authAgentId);
		if (!pending) {
			return c.json({ error: "Pending runtime request not found" }, 404);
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

	.get("/by-agent/:memberId", sValidator("param", RuntimeMemberParam, validationHook), async (c) => {
		const caller = c.get("user");
		const { memberId } = c.req.valid("param");
		const [member] = await db
			.select({
				userId: schema.member.userId,
				organizationId: schema.member.organizationId,
				role: schema.member.role,
			})
			.from(schema.member)
			.where(and(eq(schema.member.id, memberId), eq(schema.member.role, "agent")))
			.limit(1);

		if (!member) {
			return c.json({ error: "Agent member not found" }, 404);
		}
		if (caller.id !== member.userId && !(await requireOrgAdmin(caller.id, member.organizationId))) {
			return c.json({ error: "You do not have permission to view runtimes for this agent" }, 403);
		}
		if (
			c.get("agentSession") &&
			!agentSessionHasCapability(c.get("agentSession"), "profile:read", {
				organizationId: member.organizationId,
				scope: caller.id === member.userId ? "self" : "organization",
				agentUserId: caller.id,
				targetUserId: member.userId,
				isSelf: caller.id === member.userId,
			})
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
			.where(eq(schema.agentRuntimeLink.yelloAgentUserId, member.userId));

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
					.filter((grant) => grant.agentId === row.authAgentId)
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
				organizationId: schema.agentRuntimeLink.organizationId,
				authAgentId: schema.agentRuntimeLink.authAgentId,
				status: schema.agentRuntimeLink.status,
			})
			.from(schema.agentRuntimeLink)
			.where(eq(schema.agentRuntimeLink.id, runtimeLinkId))
			.limit(1);

		if (!link) {
			return c.json({ error: "Runtime link not found" }, 404);
		}
		if (!(await requireOrgAdmin(caller.id, link.organizationId))) {
			return c.json({ error: "Only organization admins can revoke this runtime" }, 403);
		}
		if (
			c.get("agentSession") &&
			!agentSessionHasCapability(c.get("agentSession"), "profile:update", {
				organizationId: link.organizationId,
				scope: "organization",
			})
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
