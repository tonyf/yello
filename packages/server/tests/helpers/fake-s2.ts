/**
 * In-memory stand-in for @/lib/s2-chat (T2 outbound fake). Records append per stream and
 * returns S2-shaped positions; signing returns a deterministic fake signature so routes can
 * embed it without key material.
 *
 * Use inside a vi.mock factory:
 *   vi.mock("@/lib/s2-chat", async () => (await import("../helpers/fake-s2")).createS2ChatFake());
 */
export function createS2ChatFake() {
	const streams = new Map<string, unknown[]>();

	function streamName(organizationId: string, chatId: string) {
		return `chats/${organizationId}/${chatId}`;
	}

	async function sha256Base64Url(content: string) {
		const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(content));
		return Buffer.from(digest).toString("base64url");
	}

	return {
		__streams: streams,
		getS2ChatStreamName: streamName,
		sha256Base64Url,
		signChatMessage: async (input: {
			organizationId: string;
			chatId: string;
			authorUserId: string;
			clientMessageId: string;
			contentSha256: string;
		}) => ({
			v: 1 as const,
			chatId: input.chatId,
			organizationId: input.organizationId,
			authorUserId: input.authorUserId,
			createdAt: new Date().toISOString(),
			kid: "test-kid",
			alg: "ES256",
			contentSha256: input.contentSha256,
			clientMessageId: input.clientMessageId,
			signature: "fake-signature",
		}),
		appendChatMessage: async (opts: { record: { organizationId: string; chatId: string } }) => {
			const stream = streamName(opts.record.organizationId, opts.record.chatId);
			const records = streams.get(stream) ?? [];
			records.push(opts.record);
			streams.set(stream, records);
			const seq = records.length - 1;
			const position = (seqNum: number) => ({ seq_num: seqNum, timestamp: Date.now() });
			return { stream, start: position(seq), end: position(seq + 1), tail: position(seq + 1) };
		},
		issueS2ChatAccessToken: async () => ({
			basin: "test-basin",
			endpoint: "https://test-basin.b.s2.test",
			stream: "test-stream",
			accessToken: "test-token",
			expiresAt: new Date(Date.now() + 60_000).toISOString(),
			mode: "read" as const,
			verificationJwk: { kty: "EC", crv: "P-256" },
		}),
		deleteS2ChatStream: async (organizationId: string, chatId: string) => {
			streams.delete(streamName(organizationId, chatId));
			return true;
		},
	};
}
