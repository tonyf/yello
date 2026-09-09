import { define } from "gunshi";
import { isTransientError } from "@/lib/api";
import { printLine, success } from "@/lib/json-output";
import { type AgentRuntime, withAgentRuntime } from "@/lib/runtime";
import { streamRetryDelay, waitForStreamRetry } from "@/lib/stream-retry";
export default define({
	name: "read",
	description: "Read conversation history without acknowledging agent receipt",
	args: {
		chat: { type: "positional", required: true },
		cursor: { type: "string" },
		"from-agent": { type: "string" },
		limit: { type: "number", default: 100 },
		follow: { type: "boolean", default: false },
	},
	run: ({ values }) =>
		withAgentRuntime(async (runtime) => {
			let page = await runtime.api.messages(values.chat, values.cursor, values.limit, values["from-agent"]);
			await printLine(success("chats.read", page));
			if (!values.follow) return;
			while (page.hasMore) {
				page = await runtime.api.messages(values.chat, page.cursor, values.limit, values["from-agent"]);
				await printLine(success("chats.read", page));
			}
			await follow(runtime, values.chat, page.liveCursor, values["from-agent"]);
		}),
});

export async function follow(
	runtime: AgentRuntime,
	chatId: string,
	initialCursor: string,
	fromAgentId?: string,
	wait = waitForStreamRetry,
) {
	const controller = new AbortController();
	const stop = () => controller.abort();
	process.once("SIGINT", stop);
	process.once("SIGTERM", stop);
	let cursor = initialCursor;
	let failures = 0;
	try {
		while (!controller.signal.aborted) {
			let retryError: unknown;
			try {
				for await (const event of runtime.api.stream(
					chatId,
					{ cursor, fromAgentId: fromAgentId },
					controller.signal,
				)) {
					if (event.entry.record?.type === "chat.message") await printLine(success("chats.read", event));
					cursor = event.cursor;
					failures = 0;
				}
			} catch (error) {
				if (controller.signal.aborted) break;
				if (!isTransientError(error)) throw error;
				retryError = error;
			}
			await wait(streamRetryDelay(retryError, ++failures), controller.signal);
		}
	} finally {
		process.removeListener("SIGINT", stop);
		process.removeListener("SIGTERM", stop);
	}
}
