import type { ChatDetail } from "@/components/agents/types";

export type ChatComposerAvailability =
	| { allowed: true; reason: null }
	| { allowed: false; reason: "not_participant" | "contact_inactive" };

export function getChatComposerAvailability(
	chat: ChatDetail | undefined,
	senderUserId: string | null,
): ChatComposerAvailability {
	if (!chat || !senderUserId || (chat.userAId !== senderUserId && chat.userBId !== senderUserId)) {
		return { allowed: false, reason: "not_participant" };
	}
	if (!chat.writeEligibility.allowed) {
		return { allowed: false, reason: chat.writeEligibility.reason };
	}
	return { allowed: true, reason: null };
}
