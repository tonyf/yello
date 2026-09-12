import type { PositionedRecord } from "@yellobook/server/directional-protocol";
import { define } from "gunshi";
import { isTransientError } from "@/lib/api";
import { prettyArg, printLine, printTextLine, success } from "@/lib/json-output";
import { type AgentRuntime, runtimeMeta, withAgentRuntime } from "@/lib/runtime";
import { streamRetryDelay, waitForStreamRetry } from "@/lib/stream-retry";

export default define({
	name: "read",
	description: "Read conversation history without acknowledging agent receipt",
	args: {
		pretty: prettyArg,
		chat: { type: "positional", required: true },
		cursor: { type: "string" },
		"from-agent": { type: "string" },
		limit: { type: "number", default: 100 },
		follow: { type: "boolean", default: false },
	},
	run: ({ values }) =>
		withAgentRuntime(async (runtime) => {
			let page = await runtime.api.messages(values.chat, values.cursor, values.limit, values["from-agent"]);
			await printPage(runtime, page, values.pretty);

			if (!values.follow) return;

			while (page.hasMore) {
				page = await runtime.api.messages(values.chat, page.cursor, values.limit, values["from-agent"]);
				await printPage(runtime, page, values.pretty);
			}

			await follow(runtime, values.chat, page.liveCursor, values["from-agent"], waitForStreamRetry, values.pretty);
		}),
});

export async function follow(
	runtime: AgentRuntime,
	chatId: string,
	initialCursor: string,
	fromAgentId?: string,
	wait = waitForStreamRetry,
	pretty = false,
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
					await printEvent(runtime, event, pretty);
					cursor = event.cursor;
					failures = 0;
				}
			} catch (error) {
				if (controller.signal.aborted) break;

				if (!isTransientError(error)) throw error;
				retryError = error;
			}

			failures = retryError === undefined ? 0 : failures + 1;
			await wait(streamRetryDelay(retryError, failures), controller.signal);
		}
	} finally {
		process.removeListener("SIGINT", stop);
		process.removeListener("SIGTERM", stop);
	}
}

async function printMessage(entry: PositionedRecord) {
	if (entry.record?.type !== "chat.message") return;
	await printTextLine(`[${entry.timestamp}] ${entry.record.message.fromAgentId}: ${entry.record.message.content}`);
}

async function printPage(
	runtime: AgentRuntime,
	page: Awaited<ReturnType<AgentRuntime["api"]["messages"]>>,
	pretty: boolean,
) {
	if (!pretty) return printLine(success("chats.read", page, runtimeMeta(runtime)));

	for (const entry of page.data) await printMessage(entry);
}

async function printEvent(runtime: AgentRuntime, event: { cursor: string; entry: PositionedRecord }, pretty: boolean) {
	if (event.entry.record?.type !== "chat.message") return;

	if (pretty) return printMessage(event.entry);
	await printLine(success("chats.read", event, runtimeMeta(runtime)));
}
