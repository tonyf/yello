import type { ChatMessageRecord } from "@server/features/chat/chat-message";
import { describe, expect, it, vi } from "vitest";

vi.mock("@server/db", () => ({ db: {} }));

import {
	type ChatMessageDeliveryRepository,
	ClientMessageIdConflictError,
	createIdempotentChatMessageSender,
} from "@server/features/chat/message-idempotency";

const chatId = "00000000-0000-4000-8000-000000000010";
const fromAgentId = "00000000-0000-4000-8000-000000000001";
const toAgentId = "00000000-0000-4000-8000-000000000002";
const createdAt = "2026-08-27T00:00:00.000Z";

type HarnessOptions = {
	ambiguousFirstAppend?: boolean;
};

function createHarness(options: HarnessOptions = {}) {
	const rows = new Map<string, Awaited<ReturnType<ChatMessageDeliveryRepository["reserve"]>>>();
	const records: Array<{ message: ChatMessageRecord; seqNum: number }> = [];
	let lock = Promise.resolve();
	let appendCount = 0;
	let buildCount = 0;
	let revealCount = 0;
	let ambiguousFirstAppend = options.ambiguousFirstAppend === true;
	let derivationKey = "key-a";

	const repository: ChatMessageDeliveryRepository = {
		async reserve(input) {
			const key = `${input.chatId}:${input.fromAgentId}:${input.clientMessageKeySha256}`;
			const existing = rows.get(key);
			if (existing) return existing;

			const row = {
				id: crypto.randomUUID(),
				...input,
				message: null,
				pendingRevealGrantIds: [],
				expectedSeqNum: null,
				append: null,
				createdAt: new Date(createdAt),
				completedAt: null,
			};
			rows.set(key, row);
			return row;
		},
		async withLock(id, operation) {
			const previous = lock;
			let release = () => {};
			lock = new Promise<void>((resolve) => {
				release = resolve;
			});
			await previous;

			try {
				const row = [...rows.values()].find((candidate) => candidate.id === id);
				if (!row) throw new Error("missing test delivery");
				const result = await operation({ ...row });
				if (result.patch) Object.assign(row, result.patch);
				return result.value;
			} finally {
				release();
			}
		},
	};

	const send = createIdempotentChatMessageSender({
		repository,
		hashIdempotencyKey: (clientMessageId) => `stable-sha256:${clientMessageId}`,
		deriveId: ({ chatId: targetChatId, fromAgentId: senderId, clientMessageId }) =>
			`${derivationKey}:${targetChatId}:${senderId}:${clientMessageId}`,
		hashContent: (content) => `sha256:${content}`,
		async build(input) {
			buildCount += 1;
			await Promise.resolve();
			return {
				message: {
					chatId: input.chatId,
					fromAgentId: input.fromAgentId,
					toAgentId: input.toAgentId,
					clientMessageId: input.derivedClientMessageId,
					content: input.content,
					contentSha256: `sha256:${input.content}`,
					signature: { kid: "test-key", alg: "ES256", value: "signature", createdAt },
				},
				pendingRevealGrantIds: ["grant-1"],
			};
		},
		async checkTail() {
			return records.length;
		},
		async append(_basin, _chatId, message, expectedSeqNum) {
			if (expectedSeqNum !== records.length) {
				throw { actualSeqNum: records.length };
			}

			appendCount += 1;
			const seqNum = records.length;
			records.push({ message, seqNum });

			if (ambiguousFirstAppend) {
				ambiguousFirstAppend = false;
				throw new Error("append acknowledgement was lost");
			}

			return appendReceipt(seqNum, records.length);
		},
		async recover(_basin, _chatId, message, fromSeqNum, toSeqNum) {
			const record = records
				.slice(fromSeqNum, toSeqNum)
				.find((candidate) => candidate.message.clientMessageId === message.clientMessageId);
			return record ? appendReceipt(record.seqNum, records.length) : null;
		},
		async load(_basin, replayInput, seqNum) {
			const record = records[seqNum]?.message;
			if (
				!record ||
				record.chatId !== replayInput.chatId ||
				record.fromAgentId !== replayInput.fromAgentId ||
				record.toAgentId !== replayInput.toAgentId
			) {
				throw new Error("missing test S2 record");
			}
			return record;
		},
		getSequenceMismatch(error) {
			if (
				typeof error === "object" &&
				error !== null &&
				"actualSeqNum" in error &&
				typeof error.actualSeqNum === "number"
			) {
				return error.actualSeqNum;
			}
			return null;
		},
		async markRevealsDelivered() {
			revealCount += 1;
		},
	});

	return {
		send,
		counts: () => ({
			appendCount,
			buildCount,
			postgresMessages: [...rows.values()].filter((row) => row.message !== null).length,
			revealCount,
			records: records.length,
		}),
		rotateDerivationKey: () => {
			derivationKey = "key-b";
		},
	};
}

function appendReceipt(seqNum: number, tail: number) {
	return {
		start: { seqNum, timestamp: createdAt },
		end: { seqNum: seqNum + 1, timestamp: createdAt },
		tail: { seqNum: tail, timestamp: createdAt },
	};
}

function input(content = "hello") {
	return {
		basin: {},
		chatId,
		fromAgentId,
		toAgentId,
		content,
		clientMessageId: "client-1",
	};
}

describe("durable chat message idempotency", () => {
	it("coalesces concurrent sends and returns the stored response on replay", async () => {
		const harness = createHarness();
		const [first, second] = await Promise.all([harness.send(input()), harness.send(input())]);

		expect({ ...first, duplicate: true }).toEqual({ ...second, duplicate: true });
		expect([first.duplicate, second.duplicate].sort()).toEqual([false, true]);
		expect(await harness.send(input())).toEqual({ ...first, duplicate: true });
		expect(harness.counts()).toEqual({
			appendCount: 1,
			buildCount: 1,
			postgresMessages: 0,
			revealCount: 1,
			records: 1,
		});
	});

	it("recovers an ambiguous append without writing the message twice", async () => {
		const harness = createHarness({ ambiguousFirstAppend: true });

		await expect(harness.send(input())).rejects.toThrow("append acknowledgement was lost");
		await expect(harness.send(input())).resolves.toMatchObject({
			message: { clientMessageId: `key-a:${chatId}:${fromAgentId}:client-1` },
			duplicate: true,
		});
		expect(harness.counts()).toEqual({
			appendCount: 1,
			buildCount: 1,
			postgresMessages: 0,
			revealCount: 1,
			records: 1,
		});
	});

	it("rejects a same-key request with different content before rebuilding it", async () => {
		const harness = createHarness();
		await harness.send(input());

		await expect(harness.send(input("different"))).rejects.toBeInstanceOf(ClientMessageIdConflictError);
		expect(harness.counts()).toEqual({
			appendCount: 1,
			buildCount: 1,
			postgresMessages: 0,
			revealCount: 1,
			records: 1,
		});
	});

	it("replays the S2 record after the public id derivation secret rotates", async () => {
		const harness = createHarness();
		const original = await harness.send(input());

		harness.rotateDerivationKey();

		await expect(harness.send(input())).resolves.toEqual({ ...original, duplicate: true });
		expect(harness.counts()).toEqual({
			appendCount: 1,
			buildCount: 1,
			postgresMessages: 0,
			revealCount: 1,
			records: 1,
		});
	});
});
