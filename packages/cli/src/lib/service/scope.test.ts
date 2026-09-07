import { expect, test } from "bun:test";
import type { AgentRuntime } from "@/lib/runtime";
import { resolveChatScope } from "./scope";

test("resolves chats after page 100 and stops when the API is exhausted", async () => {
	const id = crypto.randomUUID();
	const pages: number[] = [];
	let found = true;
	const runtime = {
		agent: { id: "self" },
		api: {
			chats: async ({ page }: { page: number }) => {
				pages.push(page);
				return {
					data:
						page === 101 && found ? [{ id, agentAId: "self", agentB: { name: "Peer", username: "peer" } }] : [],
					pagination: { hasMore: page < 101 },
				};
			},
		},
	} as unknown as AgentRuntime;
	expect(await resolveChatScope(runtime, id)).toEqual({ scope: { chatId: id }, title: "Chat with Peer (peer)" });
	expect(pages).toEqual(Array.from({ length: 101 }, (_, i) => i + 1));
	pages.length = 0;
	found = false;
	await expect(resolveChatScope(runtime, id)).rejects.toMatchObject({ code: "chat_not_found" });
	expect(pages.at(-1)).toBe(101);
});
