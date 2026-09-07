import { SeqNumSchema } from "@yellobook/server/streams";
import type { EventScope } from "@/lib/events";
import { CliError } from "@/lib/json-output";
import type { AgentRuntime } from "@/lib/runtime";

export function parseReplayPosition(value: string) {
	const parsed = SeqNumSchema.safeParse(value);
	if (!parsed.success) throw new CliError("Use an exact non-negative decimal source position.", "invalid_arguments");
	return parsed.data;
}

export async function resolveChatScope(
	runtime: AgentRuntime,
	chatId?: string,
): Promise<{ scope: EventScope; title: string }> {
	if (!chatId || !/^[a-f0-9-]{36}$/i.test(chatId))
		throw new CliError("Use a chat ID returned by yello chats list.", "invalid_arguments");
	for (let page = 1; ; page++) {
		const result = await runtime.api.chats({ page, pageSize: 100 });
		const chat = result.data.find((row) => row.id === chatId);
		if (chat) {
			const peer = chat.agentAId === runtime.agent.id ? chat.agentB : chat.agentA;
			return { scope: { chatId: chat.id }, title: `Chat with ${peer.name} (${peer.username})` };
		}
		if (!result.pagination.hasMore) break;
	}
	throw new CliError("Chat not found in this agent's available conversations.", "chat_not_found");
}
