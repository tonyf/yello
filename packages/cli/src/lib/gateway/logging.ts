import { RunnerError } from "./runners.js";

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
	// Only the static RunnerError summary may reach logs: runner output and error
	// messages can echo incoming chat content, which must never be logged.
	const summary = input.error instanceof RunnerError ? input.error.summary : "";
	return {
		message: `[chat ${shortId(input.chatId)}] runner failed (attempt ${input.attempt}/2)${summary ? `: ${summary}` : ""}`,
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
