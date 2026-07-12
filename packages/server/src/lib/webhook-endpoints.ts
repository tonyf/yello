import { eq } from "drizzle-orm";
import { db } from "@/db";
import * as schema from "@/db/schema";
import { canManageAgent } from "@/lib/agent-ownership";
import { agentSessionHasCapability } from "@/lib/auth";

export function createWebhookSigningSecret() {
	const bytes = new Uint8Array(32);
	crypto.getRandomValues(bytes);
	return Buffer.from(bytes).toString("base64url");
}

export async function getAgentUser(agentUserId: string) {
	const [agent] = await db
		.select({
			userId: schema.user.id,
			userRole: schema.user.role,
			name: schema.user.name,
		})
		.from(schema.user)
		.where(eq(schema.user.id, agentUserId))
		.limit(1);

	return agent?.userRole === "agent" ? agent : null;
}

export async function canManageAgentEndpoint(input: {
	caller: { id: string };
	agentSession: Parameters<typeof agentSessionHasCapability>[0];
	agentUserId: string;
	capability?: "profile:read" | "profile:update";
}) {
	const capability = input.capability ?? "profile:update";
	if (await canManageAgent(input.caller.id, input.agentUserId)) return true;
	if (input.caller.id !== input.agentUserId) return false;
	return agentSessionHasCapability(input.agentSession, capability, {
		scope: "self",
		agentUserId: input.caller.id,
		targetUserId: input.agentUserId,
		isSelf: true,
	});
}
