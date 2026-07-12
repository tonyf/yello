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

	function streamName(chatId: string) {
		return `chats/${chatId}`;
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
			chatId: string;
			authorUserId: string;
			clientMessageId: string;
			contentSha256: string;
		}) => ({
			v: 1 as const,
			chatId: input.chatId,
			authorUserId: input.authorUserId,
			createdAt: new Date().toISOString(),
			kid: "test-kid",
			alg: "ES256",
			contentSha256: input.contentSha256,
			clientMessageId: input.clientMessageId,
			signature: "fake-signature",
		}),
		getS2ChatTail: async (opts: { chatId: string }) => {
			const records = streams.get(streamName(opts.chatId)) ?? [];
			return { seq_num: records.length, timestamp: Date.now() };
		},
		readS2ChatRecordAt: async (opts: { chatId: string; seqNum: number }) => {
			const records = streams.get(streamName(opts.chatId)) ?? [];
			const record = records[opts.seqNum];
			if (record === undefined) return null;
			return {
				body: JSON.stringify(record),
				seqNum: opts.seqNum,
				timestamp: Date.now(),
				tail: { seq_num: records.length, timestamp: Date.now() },
			};
		},
		appendChatMessage: async (opts: { record: { chatId: string }; expectedSeqNum?: number }) => {
			const stream = streamName(opts.record.chatId);
			const records = streams.get(stream) ?? [];
			if (opts.expectedSeqNum !== undefined && records.length !== opts.expectedSeqNum) {
				throw new SeqNumMismatchError({
					message: "fake S2 sequence mismatch",
					status: 412,
					expectedSeqNum: records.length,
				});
			}
			records.push(opts.record);
			streams.set(stream, records);
			const seq = records.length - 1;
			const position = (seqNum: number) => ({ seq_num: seqNum, timestamp: Date.now() });
			return { stream, start: position(seq), end: position(seq + 1), tail: position(seq + 1) };
		},
		issueS2ChatAccessToken: async (opts: { chatId: string; mode?: "read" | "read-write" }) => ({
			basin: "test-basin",
			endpoint: "https://test-basin.b.s2.test",
			stream: streamName(opts.chatId),
			accessToken: "test-token",
			expiresAt: new Date(Date.now() + 60_000).toISOString(),
			mode: opts.mode ?? ("read" as const),
			verificationJwk: { kty: "EC", crv: "P-256" },
		}),
		deleteS2ChatStream: async (opts: { chatId: string }) => {
			const stream = streamName(opts.chatId);
			const deleted = streams.delete(stream);
			return { stream, deleted };
		},
	};
}

import { SeqNumMismatchError } from "@s2-dev/streamstore";
