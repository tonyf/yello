import { S2Error } from "@s2-dev/streamstore";
import { StreamError } from "@server/features/streams/errors";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
	return {
		agent: { id: "00000000-0000-4000-8000-000000000001" },
		basin: { stream: vi.fn(), streams: { create: vi.fn() } },
		chatFindFirst: vi.fn(),
		checkTailOrEmpty: vi.fn(),
		sourceProvisioned: true,
		replayExpired: false,
		dbDelete: vi.fn(),
		dbDeleteReturning: vi.fn(),
		dbDeleteWhere: vi.fn(),
		deleteChatStreams: vi.fn(),
		sendChatMessage: vi.fn(),
		updateChatReadCursor: vi.fn(),
		userId: "00000000-0000-4000-8000-000000000003",
	};
});

vi.mock("@server/db", () => ({
	db: {
		delete: mocks.dbDelete,
		query: { chat: { findFirst: mocks.chatFindFirst } },
	},
}));

vi.mock("@server/features/auth", () => ({
	requireAuth: async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
		c.set("user", { id: mocks.userId });
		c.set("agent", mocks.agent);
		await next();
	},
	requireAgent: async (_c: unknown, next: () => Promise<void>) => next(),
	requireHuman: async (_c: unknown, next: () => Promise<void>) => next(),
	requireAgentCapability: () => async (_c: unknown, next: () => Promise<void>) => next(),
}));

vi.mock("@server/features/chat/message-sender", () => ({
	sendChatMessage: mocks.sendChatMessage,
}));

vi.mock("@server/features/streams/source", () => ({
	resolveConversationSource: async (_kind: string, chatId: string) => ({
		id: "00000000-0000-4000-8000-000000000100",
		chatId,
		provisionedAt: mocks.sourceProvisioned ? new Date() : null,
	}),
	describeSource: (row: { id: string; chatId: string }) => ({ kind: "chat", id: row.chatId, generation: row.id }),
	provisionConversationSource: async (row: { chatId: string; provisionedAt: Date | null }) => {
		if (!row.provisionedAt) await mocks.basin.streams.create({ stream: `chats/${row.chatId}` });
	},
	insertConversationSource: vi.fn(),
}));

vi.mock("@server/features/chat/replica", () => ({
	chatReplica: async () => ({
		catchUp: async () => {
			if (mocks.replayExpired) throw new StreamError("cursor_expired", "Expired", 410);
		},
		inspect: (select: (state: { latestVisibleSeqNum: string | null }) => unknown) =>
			select({ latestVisibleSeqNum: "0" }),
	}),
}));

vi.mock("@server/features/chat/cursor", () => ({
	updateChatReadCursor: mocks.updateChatReadCursor,
}));

vi.mock("@server/infra/s2", () => ({
	chatStreamName: (chatId: string) => `chats/${chatId}`,
	checkTailOrEmpty: mocks.checkTailOrEmpty,
	deleteChatStreams: mocks.deleteChatStreams,
	useChatStore: async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
		c.set("basin", mocks.basin);
		await next();
	},
}));

vi.mock("@server/features/agents/visibility-context", () => ({
	canAgentsInteractWithRelationships: vi.fn().mockResolvedValue(true),
}));

import app from "./chats";

const chatId = "00000000-0000-4000-8000-000000000010";
const peerAgentId = "00000000-0000-4000-8000-000000000002";
const createdAt = "2026-08-27T00:00:00.000Z";

function response() {
	return {
		message: {
			chatId,
			fromAgentId: mocks.agent.id,
			toAgentId: peerAgentId,
			clientMessageId: "derived-client-1",
			content: "hello",
			contentSha256: "sha256:hello",
			signature: { kid: "test", alg: "ES256", value: "signature", createdAt },
		},
		append: {
			start: { seqNum: 0, timestamp: createdAt },
			end: { seqNum: 1, timestamp: createdAt },
			tail: { seqNum: 1, timestamp: createdAt },
		},
	};
}

function sendRequest(content = "hello") {
	return app.request(`/${chatId}/messages`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ content, clientMessageId: "client-1" }),
	});
}

function deleteRequest() {
	return app.request(`/${chatId}`, { method: "DELETE" });
}

describe("chat routes", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.sourceProvisioned = true;
		mocks.replayExpired = false;
		mocks.basin.streams.create.mockReset().mockResolvedValue(undefined);
		mocks.dbDelete.mockReturnValue({ where: mocks.dbDeleteWhere });
		mocks.dbDeleteWhere.mockReturnValue({ returning: mocks.dbDeleteReturning });
		mocks.dbDeleteReturning.mockResolvedValue([{ id: chatId }]);
		mocks.deleteChatStreams.mockResolvedValue(undefined);
		mocks.checkTailOrEmpty.mockResolvedValue({
			tail: { seqNum: 1, timestamp: new Date(createdAt) },
		});
		mocks.basin.stream.mockReturnValue({
			checkTail: mocks.checkTailOrEmpty,
			read: vi.fn().mockResolvedValue({
				records: [
					{ seqNum: 0, body: JSON.stringify(response().message), timestamp: new Date(createdAt), headers: [] },
				],
			}),
		});
		mocks.updateChatReadCursor.mockResolvedValue({
			id: "00000000-0000-4000-8000-000000000020",
			chatId,
			agentId: mocks.agent.id,
			lastReadSeqNum: 0,
			updatedAt: new Date(createdAt),
		});
		mocks.chatFindFirst.mockResolvedValue({
			id: chatId,
			agentAId: mocks.agent.id,
			agentBId: peerAgentId,
			agentA: { id: mocks.agent.id, userId: mocks.userId, organizationId: null, visibility: "private" },
			agentB: { id: peerAgentId, userId: mocks.userId, organizationId: null, visibility: "private" },
		});
	});

	it("returns the same 201 body for concurrent/replayed idempotent sends", async () => {
		let durableSend: Promise<ReturnType<typeof response>> | undefined;
		mocks.sendChatMessage.mockImplementation(() => {
			durableSend ??= Promise.resolve().then(response);
			return durableSend;
		});

		const [first, second] = await Promise.all([sendRequest(), sendRequest()]);
		const replay = await sendRequest();

		expect([first.status, second.status, replay.status]).toEqual([201, 201, 201]);
		expect(await first.json()).toEqual(await second.json());
		expect(await replay.json()).toEqual(response());
	});

	it("returns 409 when the same client message id is reused with different content", async () => {
		mocks.sendChatMessage
			.mockResolvedValueOnce(response())
			.mockRejectedValueOnce(
				new StreamError("operation_conflict", "This operation key was already used for a different request."),
			);

		expect((await sendRequest()).status).toBe(201);
		const conflict = await sendRequest("different");

		expect(conflict.status).toBe(409);
		expect(await conflict.json()).toEqual({
			error: "client_message_id_conflict",
			message: "This operation key was already used for a different request.",
		});
	});

	it("serves tail probes and retained pages when the durable index prefix expired", async () => {
		mocks.replayExpired = true;
		mocks.checkTailOrEmpty.mockResolvedValue({ tail: { seqNum: 12, timestamp: new Date(createdAt) } });
		const read = vi.fn().mockResolvedValue({
			records: [
				{ seqNum: 10, body: JSON.stringify(response().message), timestamp: new Date(createdAt), headers: [] },
				{
					seqNum: 11,
					body: JSON.stringify({
						version: 2,
						kind: "stream.snapshot",
						source: { kind: "chat", id: chatId, generation: "00000000-0000-4000-8000-000000000100" },
						coversBefore: "11",
						state: {},
						checksum: "x",
						createdAt,
					}),
					timestamp: new Date(createdAt),
					headers: [],
				},
			],
		});
		mocks.basin.stream.mockReturnValue({ checkTail: mocks.checkTailOrEmpty, read });
		const probe = await app.request(`/${chatId}/messages?startIdx=999`);
		expect(probe.status).toBe(200);
		expect(await probe.json()).toMatchObject({ data: [], latestVisibleSeqNum: 10 });
		const page = await app.request(`/${chatId}/messages?startIdx=10`);
		expect(page.status).toBe(200);
		expect(await page.json()).toMatchObject({ latestVisibleSeqNum: 10, data: [{ seqNum: 10 }, { seqNum: 11 }] });
	});
	it("preserves past-tail empty-page probes with the visible content position", async () => {
		const page = await app.request(`/${chatId}/messages?startIdx=${Number.MAX_SAFE_INTEGER}&limit=1`);
		expect(page.status).toBe(200);
		expect(await page.json()).toMatchObject({ data: [], tail: { seqNum: 1 }, latestVisibleSeqNum: 0 });
		expect(mocks.basin.stream().read).not.toHaveBeenCalled();
	});

	it("advances the server cursor only after an explicit record acknowledgement", async () => {
		const page = await app.request(`/${chatId}/messages?startIdx=0&limit=100`);

		expect(page.status).toBe(200);
		expect(mocks.updateChatReadCursor).not.toHaveBeenCalled();

		const acknowledged = await app.request(`/${chatId}/cursor`, {
			method: "PATCH",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ lastReadSeqNum: 0 }),
		});

		expect(acknowledged.status).toBe(200);
		expect(mocks.updateChatReadCursor).toHaveBeenCalledWith(chatId, mocks.agent.id, 0);
	});

	it("does not allow an acknowledgement to skip beyond the current tail", async () => {
		const response = await app.request(`/${chatId}/cursor`, {
			method: "PATCH",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ lastReadSeqNum: 1 }),
		});

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ error: "cursor_beyond_tail" });
		expect(mocks.updateChatReadCursor).not.toHaveBeenCalled();
	});

	it("keeps a never-written chat subscribed until its first record arrives", async () => {
		let exists = false;
		mocks.sourceProvisioned = false;
		mocks.checkTailOrEmpty.mockResolvedValue({ tail: { seqNum: 0, timestamp: new Date(createdAt) } });
		let releaseFirstMessage!: () => void;
		const firstMessage = new Promise<void>((resolve) => {
			releaseFirstMessage = resolve;
		});
		const body = JSON.stringify(response().message);
		const readSession = vi.fn(async () => {
			if (!exists) throw new S2Error({ status: 404, message: "Stream not found" });
			return (async function* () {
				await firstMessage;
				yield { seqNum: 0, body, timestamp: new Date(createdAt), headers: [] };
			})();
		});
		mocks.basin.stream.mockReturnValue({ readSession, checkTail: mocks.checkTailOrEmpty });
		mocks.basin.streams.create.mockImplementation(async () => {
			exists = true;
		});

		const result = await app.request(`/${chatId}/messages/stream?startIdx=0`);
		expect(result.status).toBe(200);
		expect(result.headers.get("content-type")).toContain("text/event-stream");
		expect(mocks.basin.streams.create).toHaveBeenCalledWith({ stream: `chats/${chatId}` });
		expect(readSession).toHaveBeenCalledTimes(1);
		expect(readSession).toHaveBeenLastCalledWith(
			{ start: { from: { seqNum: 0 }, clamp: false }, ignoreCommandRecords: false },
			{ signal: expect.any(AbortSignal) },
		);

		if (!result.body) throw new Error("Missing SSE response body");
		const reader = result.body.getReader();
		let settled = false;
		const pending = reader.read().then((value) => {
			settled = true;
			return value;
		});
		await Promise.resolve();
		expect(settled).toBe(false);
		releaseFirstMessage();
		const first = await pending;
		expect(first.done).toBe(false);
		expect(new TextDecoder().decode(first.value)).toBe(`event: message\ndata: ${body}\nid: 0\n\n`);
		expect((await reader.read()).done).toBe(true);
	});

	it("rejects a checkpoint beyond the tail without opening a subscription", async () => {
		const readSession = vi.fn();
		mocks.basin.stream.mockReturnValue({ readSession, checkTail: mocks.checkTailOrEmpty });
		const result = await app.request(`/${chatId}/messages/stream?startIdx=7`);
		expect(result.status).toBe(400);
		expect(readSession).not.toHaveBeenCalled();
	});
	it("does not recreate missing history for a provisioned conversation", async () => {
		mocks.checkTailOrEmpty.mockRejectedValue(new S2Error({ status: 404, message: "Missing history" }));
		const result = await app.request(`/${chatId}/messages/stream?startIdx=0`);
		expect(result.status).toBe(503);
		expect(mocks.basin.streams.create).not.toHaveBeenCalled();
	});
	it("does not commit an SSE success if provisioning fails", async () => {
		mocks.sourceProvisioned = false;
		mocks.basin.streams.create.mockRejectedValue(new S2Error({ status: 503, message: "Unavailable" }));
		const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
		try {
			const result = await app.request(`/${chatId}/messages/stream?startIdx=0`);
			expect(result.status).toBe(500);
			expect(result.headers.get("content-type")).not.toContain("text/event-stream");
		} finally {
			consoleError.mockRestore();
		}
	});

	it("does not open or create a stream when the chat is not accessible", async () => {
		mocks.chatFindFirst.mockResolvedValue(undefined);
		const result = await app.request(`/${chatId}/messages/stream?startIdx=0`);
		expect(result.status).toBe(404);
		expect(mocks.basin.stream).not.toHaveBeenCalled();
		expect(mocks.basin.streams.create).not.toHaveBeenCalled();
	});

	it("commits a chat deletion before deleting its external stream", async () => {
		const response = await deleteRequest();

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ id: chatId });
		expect(mocks.dbDeleteReturning).toHaveBeenCalledOnce();
		expect(mocks.deleteChatStreams).toHaveBeenCalledWith(chatId);
		expect(mocks.dbDeleteReturning.mock.invocationCallOrder[0]).toBeLessThan(
			mocks.deleteChatStreams.mock.invocationCallOrder[0],
		);
	});

	it("keeps a committed chat deletion successful when stream cleanup fails", async () => {
		const cleanupError = new Error("S2 unavailable");
		mocks.deleteChatStreams.mockRejectedValue(cleanupError);
		const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);

		const response = await deleteRequest();

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ id: chatId });
		expect(consoleError).toHaveBeenCalledWith("[chats] Failed to delete chat stream", {
			chatId,
			error: cleanupError.message,
		});
		consoleError.mockRestore();
	});
});
