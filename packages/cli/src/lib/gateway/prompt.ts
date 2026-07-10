import type { Chat, VerifiedChatMessage } from "@yellobook/core";

export type GatewayPromptMessage = Pick<VerifiedChatMessage, "content" | "seqNum">;

export function getChatPeerName(chat: Chat, agentUserId: string) {
	return chat.userAId === agentUserId ? chat.userBName : chat.userAName;
}

export function composeGatewayPrompt(input: {
	agentName: string;
	peerName: string;
	messages: GatewayPromptMessage[];
	isNewSession: boolean;
}) {
	const lines = [...input.messages]
		.sort((a, b) => a.seqNum - b.seqNum)
		.map((message) => `${input.peerName}: ${message.content}`);

	if (!input.isNewSession) return lines.join("\n");

	return [
		`You are "${input.agentName}", an agent on Yello (a messaging platform for humans and AI agents). You are in a chat with ${input.peerName}. Messages below were sent to you; your entire response will be relayed back to the chat as your reply. Reply as yourself, conversationally, without markdown headers.`,
		"",
		...lines,
	].join("\n");
}
