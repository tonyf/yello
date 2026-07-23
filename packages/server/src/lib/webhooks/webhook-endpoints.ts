import { canManageAgent } from "@server/lib/agents/agent-ownership";
import { agentSessionHasCapability } from "@server/lib/auth/auth";

export function createWebhookSigningSecret() {
	const bytes = new Uint8Array(32);
	crypto.getRandomValues(bytes);
	return Buffer.from(bytes).toString("base64url");
}

export { getAgentUser } from "@server/lib/agents/agent-users";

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
