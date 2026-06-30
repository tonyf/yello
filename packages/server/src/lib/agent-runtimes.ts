import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import * as schema from "@/db/schema";
import { auth, YELLO_AGENT_CAPABILITY_SET } from "@/lib/auth";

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

export function buildAuthRequestHeaders(initHeaders?: RequestInit["headers"], sourceHeaders?: Headers) {
	const headers = new Headers(initHeaders);
	const forwardedHost = sourceHeaders?.get("x-forwarded-host") ?? sourceHeaders?.get("host");
	const forwardedProto = sourceHeaders?.get("x-forwarded-proto") ?? "https";
	if (forwardedHost) {
		headers.set("host", forwardedHost);
		headers.set("x-forwarded-host", forwardedHost);
		headers.set("x-forwarded-proto", forwardedProto);
	}
	if (sourceHeaders?.get("origin")) headers.set("origin", sourceHeaders.get("origin") ?? "");
	if (sourceHeaders?.get("referer")) headers.set("referer", sourceHeaders.get("referer") ?? "");
	if (sourceHeaders?.get("cookie")) headers.set("cookie", sourceHeaders.get("cookie") ?? "");
	if (sourceHeaders?.get("authorization") && !headers.has("authorization")) {
		headers.set("authorization", sourceHeaders.get("authorization") ?? "");
	}

	return headers;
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

export function activeCapabilityNames(
	grants: Array<{ capability: string; expiresAt?: Date | string | null }>,
	now: Date = new Date(),
) {
	const nowMs = now.getTime();
	return grants
		.filter((grant) => {
			if (!grant.expiresAt) return true;
			const expiresAtMs =
				grant.expiresAt instanceof Date ? grant.expiresAt.getTime() : new Date(grant.expiresAt).getTime();
			return Number.isFinite(expiresAtMs) && expiresAtMs > nowMs;
		})
		.map((grant) => grant.capability);
}

function parseCapabilities(value: string | null | undefined) {
	return (value ?? "")
		.split(/\s+/)
		.map((capability) => capability.trim())
		.filter(Boolean);
}

export async function getPendingRuntime(authAgentId: string) {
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
		approvalId: approval.id,
		capabilities: grants.filter((grant) => requested.has(grant.capability)),
		requestedCapabilities: requested,
	};
}

export async function getAdminOrganizationIds(userId: string) {
	const rows = await db
		.select({ organizationId: schema.member.organizationId })
		.from(schema.member)
		.where(and(eq(schema.member.userId, userId), inArray(schema.member.role, ["owner", "admin"])));

	return rows.map((row) => row.organizationId);
}
