/**
 * In-memory stand-in for the small S2 transport boundary used by lifecycle tests.
 */
export function createS2Fake() {
	const streams = new Map<string, unknown[]>();

	function streamName(chatId: string) {
		return `chats/${chatId}`;
	}

	return {
		__streams: streams,
		chatStreamName: streamName,
		deleteStream: async (stream: string) => {
			const deleted = streams.delete(stream);
			return { stream, deleted };
		},
	};
}
