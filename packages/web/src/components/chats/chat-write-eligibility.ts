import type { ChatDetail } from "@/components/agents/types";

export type ChatComposerAvailability =
	| { allowed: true; reason: null }
	| { allowed: false; reason: "not_participant" | "contact_inactive" };

export function getChatComposerAvailability(
	chat: ChatDetail | undefined,
	senderAgentId: string | null,
): ChatComposerAvailability {
	if (!chat || !senderAgentId || (chat.agentAId !== senderAgentId && chat.agentBId !== senderAgentId)) {
		return { allowed: false, reason: "not_participant" };
	}
	if (!chat.writeEligibility?.allowed) {
		return {
			allowed: false,
			reason: chat.writeEligibility?.reason === "contact_inactive" ? "contact_inactive" : "not_participant",
		};
	}
	return { allowed: true, reason: null };
}
