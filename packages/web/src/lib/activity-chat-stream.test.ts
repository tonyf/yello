import {
	decodeConversationCursor,
	encodeConversationCursor,
	newDirectionalLayout,
} from "@yellobook/server/directional-protocol";
import { afterEach, expect, it, vi } from "vitest";
import { streamVisibleChats, type ChatSubscriptionSeed } from "./activity-chat-stream";

const a = "20000000-0000-4000-8000-000000000001",
	b = "20000000-0000-4000-8000-000000000002";

const ids = ["10000000-0000-4000-8000-000000000001", "10000000-0000-4000-8000-000000000002"];

const layouts = ids.map((id) => newDirectionalLayout(id, a, b));

function seed(index: number): ChatSubscriptionSeed {
	const id = ids[index];

	return {
		chatId: id,
		cursor: encodeConversationCursor({
			v: 2,
			chatId: id,
			fromAgentId: null,
			directions: layouts[index].directions.map((d) => ({ ...d, position: "1", tail: "1" })),
		}),
		entry: {
			id: `old-${id}`,
			occurredAt: new Date().toISOString(),
			kind: "message",
			source: { id, kind: "chat", name: "Chat" },
			from: { id: a, name: "A", image: null, kind: "agent" },
			to: { id: b, name: "B", image: null, kind: "agent" },
			preview: "Old",
			truncated: false,
		},
	};
}

function frame(index: number) {
	const cursor = decodeConversationCursor(seed(index).cursor);
	cursor.directions[0].position = "2";
	cursor.directions[0].tail = "2";
	const common = { v: 2, chatId: ids[index], authorAgentId: a, operationId: crypto.randomUUID(), recordIndex: 0 };

	const entry = {
		direction: layouts[index].directions[0],
		position: "1",
		timestamp: new Date().toISOString(),
		record: {
			...common,
			type: "chat.message",
			message: {
				chatId: ids[index],
				id: crypto.randomUUID(),
				fromAgentId: a,
				toAgentId: b,
				clientMessageId: crypto.randomUUID(),
				content: `New ${index}`,
				contentSha256: "hash",
				signature: { kid: "key", alg: "ES256", value: "sig", createdAt: new Date().toISOString() },
			},
		},
	};

	return `event: message\nid: ${encodeConversationCursor(cursor)}\ndata: ${JSON.stringify(entry)}\n\n`;
}

afterEach(() => {
	vi.unstubAllGlobals();
});

it("uses one connection for two chats and resumes each chat from its last delivered cursor", async () => {
	const controller = new AbortController();
	let calls = 0;
	const requests: { chats: { chatId: string; cursor: string }[] }[] = [];
	vi.stubGlobal(
		"fetch",
		vi.fn(async (_url, init) => {
			requests.push(JSON.parse(init.body));

			if (++calls === 1)
				return new Response(frame(0) + frame(1), { headers: { "Content-Type": "text/event-stream" } });
			controller.abort();

			return new Response("");
		}),
	);
	const message = vi.fn();
	const progress = vi.fn();
	await streamVisibleChats([seed(0), seed(1)], controller.signal, { connection: vi.fn(), message, progress });
	expect(requests).toHaveLength(2);
	expect(requests[0].chats.map((chat) => chat.chatId)).toEqual(ids);
	expect(message.mock.calls.map(([entry]) => entry.preview)).toEqual(["New 0", "New 1"]);
	expect(progress).toHaveBeenCalledTimes(2);

	for (const chat of requests[1].chats)
		expect(decodeConversationCursor(chat.cursor).directions.map((d) => d.position)).toEqual(["2", "1"]);
});
