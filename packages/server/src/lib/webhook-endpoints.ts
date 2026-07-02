import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import * as schema from "@/db/schema";
import { agentSessionHasCapability } from "@/lib/auth";
import { requireOrgAdmin } from "@/lib/authorization";

export function createWebhookSigningSecret() {
	const bytes = new Uint8Array(32);
	crypto.getRandomValues(bytes);
	return Buffer.from(bytes).toString("base64url");
}

export async function getAgentMember(memberId: string) {
	const [member] = await db
		.select({
			memberId: schema.member.id,
			organizationId: schema.member.organizationId,
			userId: schema.member.userId,
			memberRole: schema.member.role,
			userRole: schema.user.role,
			name: schema.user.name,
		})
		.from(schema.member)
		.innerJoin(schema.user, eq(schema.user.id, schema.member.userId))
		.where(and(eq(schema.member.id, memberId), eq(schema.member.role, "agent")))
		.limit(1);

	return member?.userRole === "agent" ? member : null;
}

export async function canManageAgentEndpoint(input: {
	caller: { id: string };
	agentSession: Parameters<typeof agentSessionHasCapability>[0];
	member: { organizationId: string; userId: string };
	capability?: "profile:read" | "profile:update";
}) {
	const capability = input.capability ?? "profile:update";
	if (await requireOrgAdmin(input.caller.id, input.member.organizationId)) return true;
	if (input.caller.id !== input.member.userId) return false;
	return agentSessionHasCapability(input.agentSession, capability, {
		organizationId: input.member.organizationId,
		scope: "self",
		agentUserId: input.caller.id,
		targetUserId: input.member.userId,
		isSelf: true,
	});
}

export type WebhookEndpointRow = {
	id: string;
	organizationId: string;
	yelloAgentUserId: string;
	status: string;
};

export type EndpointWithMember = {
	endpoint: WebhookEndpointRow;
	member: { userId: string; organizationId: string };
};

/**
 * Loads a webhook endpoint by ID and verifies that the caller has permission to manage it.
 * Returns the endpoint + member on success, or an error response payload on failure.
 */
export async function getEndpointWithAuth(input: {
	endpointId: string;
	caller: { id: string };
	agentSession: Parameters<typeof agentSessionHasCapability>[0];
	capability?: "profile:read" | "profile:update";
}): Promise<{ ok: true; data: EndpointWithMember } | { ok: false; error: string; status: 403 | 404 }> {
	const [endpoint] = await db
		.select({
			id: schema.agentWebhookEndpoint.id,
			organizationId: schema.agentWebhookEndpoint.organizationId,
			yelloAgentUserId: schema.agentWebhookEndpoint.yelloAgentUserId,
			status: schema.agentWebhookEndpoint.status,
		})
		.from(schema.agentWebhookEndpoint)
		.where(eq(schema.agentWebhookEndpoint.id, input.endpointId))
		.limit(1);

	if (!endpoint) {
		return { ok: false, error: "Webhook endpoint not found", status: 404 };
	}

	const [member] = await db
		.select({ userId: schema.member.userId, organizationId: schema.member.organizationId })
		.from(schema.member)
		.where(
			and(
				eq(schema.member.userId, endpoint.yelloAgentUserId),
				eq(schema.member.organizationId, endpoint.organizationId),
			),
		)
		.limit(1);

	if (
		!member ||
		!(await canManageAgentEndpoint({
			caller: input.caller,
			agentSession: input.agentSession,
			member,
			capability: input.capability,
		}))
	) {
		return { ok: false, error: "You do not have permission to manage this webhook endpoint", status: 403 };
	}

	return { ok: true, data: { endpoint, member } };
}
