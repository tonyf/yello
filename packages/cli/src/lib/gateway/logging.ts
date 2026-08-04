export function gatewayMessageReceivedLog(input: {
	chatId: string;
	peerName: string;
	seqNum: number;
	authorAgentId: string;
}) {
	return {
		message: `[chat ${shortId(input.chatId)}] received message ${input.seqNum} from ${input.peerName}`,
		metadata: {
			chatId: input.chatId,
			seqNum: input.seqNum,
			authorAgentId: input.authorAgentId,
		},
	};
}

export function gatewayRunnerFailureLog(input: { chatId: string; attempt: number; error: unknown }) {
	return {
		message: `[chat ${shortId(input.chatId)}] runner failed (attempt ${input.attempt}/2)`,
		metadata: {
			chatId: input.chatId,
			attempt: input.attempt,
			errorType: input.error instanceof Error ? input.error.name : "unknown",
		},
	};
}

function shortId(value: string) {
	return value.length <= 8 ? value : value.slice(0, 8);
}
