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
