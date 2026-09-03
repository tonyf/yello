import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
	class ClientMessageIdConflictError extends Error {
		readonly code = "client_message_id_conflict";

		constructor() {
			super("clientMessageId is already associated with different content");
		}
	}

	return {
		agent: { id: "00000000-0000-4000-8000-000000000001" },
		agentRows: [] as Array<{
			id: string;
			userId: string;
			organizationId: string | null;
			visibility: "private" | "organization" | "public";
		}>,
		basin: { stream: vi.fn() },
		chatFindMany: vi.fn(),
		chatFindFirst: vi.fn(),
		checkTailOrEmpty: vi.fn(),
		ClientMessageIdConflictError,
		dbDelete: vi.fn(),
		dbDeleteReturning: vi.fn(),
		dbDeleteWhere: vi.fn(),
		dbLeftJoin: vi.fn(),
		dbSelect: vi.fn(),
		dbSelectFrom: vi.fn(),
		dbSelectWhere: vi.fn(),
		deleteChatStreams: vi.fn(),
		loadSwarmForCaller: vi.fn(),
		sendChatMessageIdempotently: vi.fn(),
		updateChatReadCursor: vi.fn(),
		userId: "00000000-0000-4000-8000-000000000003",
	};
});

vi.mock("@server/db", () => ({
	db: {
		delete: mocks.dbDelete,
		select: mocks.dbSelect,
		query: { chat: { findMany: mocks.chatFindMany, findFirst: mocks.chatFindFirst } },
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

vi.mock("@server/features/chat/message-idempotency", () => ({
	ClientMessageIdConflictError: mocks.ClientMessageIdConflictError,
	sendChatMessageIdempotently: mocks.sendChatMessageIdempotently,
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

vi.mock("@server/features/swarms/swarms", () => ({
	loadSwarmForCaller: mocks.loadSwarmForCaller,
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

function createRequest() {
	return app.request("/", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ fromAgentId: mocks.agent.id, toAgentId: peerAgentId }),
	});
}

describe("chat routes", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.agentRows = [
			{ id: mocks.agent.id, userId: mocks.userId, organizationId: null, visibility: "private" },
			{ id: peerAgentId, userId: mocks.userId, organizationId: null, visibility: "private" },
		];
		mocks.dbSelect.mockReturnValue({ from: mocks.dbSelectFrom });
		mocks.dbSelectFrom.mockReturnValue({ leftJoin: mocks.dbLeftJoin });
		mocks.dbLeftJoin.mockReturnValue({ where: mocks.dbSelectWhere });
		mocks.dbSelectWhere.mockImplementation(async () => mocks.agentRows);
		mocks.dbDelete.mockReturnValue({ where: mocks.dbDeleteWhere });
		mocks.dbDeleteWhere.mockReturnValue({ returning: mocks.dbDeleteReturning });
		mocks.dbDeleteReturning.mockResolvedValue([{ id: chatId }]);
		mocks.chatFindMany.mockResolvedValue([]);
		mocks.loadSwarmForCaller.mockResolvedValue({});
		mocks.deleteChatStreams.mockResolvedValue(undefined);
		mocks.checkTailOrEmpty.mockResolvedValue({
			tail: { seqNum: 1, timestamp: new Date(createdAt) },
		});
		mocks.basin.stream.mockReturnValue({
			read: vi.fn().mockResolvedValue({
				records: [{ seqNum: 0, body: JSON.stringify(response().message) }],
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

	it("lists all caller chats without adding swarm membership filters", async () => {
		const result = await app.request("/");

		expect(result.status).toBe(200);
		expect(mocks.loadSwarmForCaller).not.toHaveBeenCalled();
		expect(mocks.chatFindMany.mock.calls[0]?.[0].where).toEqual({
			OR: [{ agentAId: { eq: mocks.agent.id } }, { agentBId: { eq: mocks.agent.id } }],
		});
	});

	it("lists chats between current or historical members of an authorized swarm", async () => {
		const swarmId = "00000000-0000-4000-8000-000000000030";
		const result = await app.request(`/?swarmId=${swarmId}`);

		expect(result.status).toBe(200);
		expect(mocks.loadSwarmForCaller).toHaveBeenCalledWith(expect.anything(), swarmId, {
			userId: mocks.userId,
			agent: mocks.agent,
		});
		expect(mocks.chatFindMany.mock.calls[0]?.[0].where).toMatchObject({
			agentA: { swarmMemberships: { swarmId: { eq: swarmId } } },
			agentB: { swarmMemberships: { swarmId: { eq: swarmId } } },
		});
	});

	it.each(["revoked", "expired"])("rejects a %s ephemeral recipient when creating a new chat", async () => {
		// The live-profile predicate filters the retired recipient from the joined
		// profile/runtime query, regardless of whether status or expiry made it dead.
		const [sender] = mocks.agentRows;
		if (!sender) throw new Error("Expected the active sender fixture");
		mocks.agentRows = [sender];

		const result = await createRequest();

		expect(result.status).toBe(403);
		expect(await result.json()).toEqual({ error: "Cannot create a chat with the specified recipient" });
		expect(mocks.dbLeftJoin).toHaveBeenCalledOnce();
	});

	it("keeps historical chats readable after a participant retires", async () => {
		mocks.chatFindMany.mockResolvedValue([
			{
				id: chatId,
				agentAId: mocks.agent.id,
				agentBId: peerAgentId,
				createdAt: new Date(createdAt),
				agentA: {
					id: mocks.agent.id,
					name: "Active agent",
					username: "active-agent",
					image: null,
					userId: mocks.userId,
					user: { id: mocks.userId, username: "owner" },
				},
				agentB: {
					id: peerAgentId,
					name: "Retired agent",
					username: "retired-agent",
					image: null,
					userId: mocks.userId,
					user: { id: mocks.userId, username: "owner" },
				},
			},
		]);

		const result = await app.request("/");
		const body = await result.json();

		expect(result.status).toBe(200);
		expect(body.data).toEqual([
			expect.objectContaining({
				id: chatId,
				agentB: expect.objectContaining({ handle: "owner/retired-agent" }),
			}),
		]);
	});

	it("returns the same 201 body for concurrent/replayed idempotent sends", async () => {
		let durableSend: Promise<ReturnType<typeof response>> | undefined;
		mocks.sendChatMessageIdempotently.mockImplementation(() => {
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
		mocks.sendChatMessageIdempotently
			.mockResolvedValueOnce(response())
			.mockRejectedValueOnce(new mocks.ClientMessageIdConflictError());

		expect((await sendRequest()).status).toBe(201);
		const conflict = await sendRequest("different");

		expect(conflict.status).toBe(409);
		expect(await conflict.json()).toEqual({
			error: "client_message_id_conflict",
			message: "clientMessageId is already associated with different content",
		});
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
