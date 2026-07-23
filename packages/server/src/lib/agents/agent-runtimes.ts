import { db } from "@server/db";
import * as schema from "@server/db/schema";
import { buildAuthRequestHeaders } from "@server/lib/agents/agent-runtime-helpers";
import { auth, YELLO_AGENT_CAPABILITY_SET } from "@server/lib/auth/auth";
import { and, eq } from "drizzle-orm";

export { normalizeRuntimeUserCode, verifyRuntimeUserCode } from "@server/lib/agents/agent-runtime-helpers";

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

export async function callAuth(path: string, init: RequestInit, sourceHeaders?: Headers, sourceUrl?: string) {
	const headers = buildAuthRequestHeaders(init.headers, sourceHeaders);

	return auth.handler(
		new Request(authUrl(path, sourceHeaders, sourceUrl), {
			...init,
			headers,
		}),
	);
}

export async function readAuthJson(res: Response) {
	const text = await res.text();
	if (!text) return {};
	try {
		return JSON.parse(text) as Record<string, unknown>;
	} catch {
		return { message: text };
	}
}

export function validateCapabilityList(capabilities: string[]) {
	const unknown = capabilities.filter((capability) => !YELLO_AGENT_CAPABILITY_SET.has(capability));
	return unknown.length === 0 ? null : unknown;
}

function parseCapabilities(value: string | null | undefined) {
	return (value ?? "")
		.split(/\s+/)
		.map((capability) => capability.trim())
		.filter(Boolean);
}

export async function getRuntimeApproval(authAgentId: string, approvalRequestId?: string) {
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
			userCodeHash: schema.approvalRequest.userCodeHash,
			expiresAt: schema.approvalRequest.expiresAt,
		})
		.from(schema.approvalRequest)
		.where(
			and(
				eq(schema.approvalRequest.agentId, authAgentId),
				eq(schema.approvalRequest.method, "device_authorization"),
				approvalRequestId
					? eq(schema.approvalRequest.id, approvalRequestId)
					: eq(schema.approvalRequest.status, "pending"),
			),
		)
		.limit(1);

	if (!approval) return null;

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

	const requested = new Set(
		[...parseCapabilities(approval.capabilities), ...grants.map((grant) => grant.capability)].filter((capability) =>
			YELLO_AGENT_CAPABILITY_SET.has(capability),
		),
	);

	return {
		runtime,
		approvalId: approval.id,
		approvalStatus: approval.status,
		approvalExpiresAt: approval.expiresAt,
		userCodeHash: approval.userCodeHash,
		capabilities: grants.filter(
			(grant) => YELLO_AGENT_CAPABILITY_SET.has(grant.capability) && requested.has(grant.capability),
		),
		requestedCapabilities: requested,
	};
}

export async function getPendingRuntime(authAgentId: string) {
	const approval = await getRuntimeApproval(authAgentId);
	return !approval || approval.approvalStatus !== "pending" || approval.approvalExpiresAt < new Date()
		? null
		: approval;
}
