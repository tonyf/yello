import { define } from "gunshi";
import { z } from "zod";
import { defineGroup } from "@/commands/group";
import { localDeliveryRequest, nativeDeliveryStatus } from "@/lib/delivery/client";
import { configureDelivery } from "@/lib/delivery/preferences";

export { localDeliveryRequest } from "@/lib/delivery/client";

import { runNativeDelivery } from "@/lib/delivery/runner";
import { prettyArg, printSuccess } from "@/lib/json-output";
import { runtimeMeta, withAgentRuntime } from "@/lib/runtime";

const chatArg = { type: "string" as const, required: true as const, description: "Chat ID" };

const inspect = define({
	name: "inspect",
	description: "Inspect durable S2 receipts, recent operations, and writer ownership",
	args: { chat: chatArg },
	run: ({ values }) =>
		withAgentRuntime(async (runtime) =>
			printSuccess("delivery.inspect", await runtime.api.inspectDelivery(values.chat), runtimeMeta(runtime)),
		),
});

// A batch comes from one chat or from the agent's event inbox; the connector rejects both or neither.
const batchSource = {
	chat: { type: "string" as const, description: "Chat ID of a chat batch" },
	inbox: { type: "boolean" as const, description: "Acknowledge or read the event inbox batch" },
};

const ack = define({
	name: "ack",
	description: "Explicitly acknowledge the currently presented batch",
	args: {
		...batchSource,
		batch: { type: "string", required: true },
		receipt: { type: "string", required: true },
		reply: { type: "string", description: "Reply in the chat while acknowledging (chat batches only)" },
	},
	run: ({ values }) =>
		withAgentRuntime(async (runtime) =>
			printSuccess("delivery.ack", await localDeliveryRequest("ack", values, runtime), runtimeMeta(runtime)),
		),
});

const ticket = define({
	name: "ticket",
	description: "Mint a single-use ticket so the Claude Code Monitor tool can open this session's Yello stream",
	run: () =>
		withAgentRuntime(async (runtime) =>
			printSuccess("delivery.ticket", await localDeliveryRequest("ticket", {}, runtime), runtimeMeta(runtime)),
		),
});

const streamStatus = define({
	name: "stream-status",
	description: "Report whether a Monitor holds this session's Yello stream and how many batches wait",
	run: () =>
		withAgentRuntime(async (runtime) =>
			printSuccess(
				"delivery.stream-status",
				await localDeliveryRequest("stream-status", {}, runtime),
				runtimeMeta(runtime),
			),
		),
});

const status = define({
	name: "status",
	description: "Inspect delivery selection, discovery, and per-chat recovery",
	args: { pretty: prettyArg, chat: { type: "string" }, offset: { type: "number", default: 0 } },
	run: async ({ values }) => {
		const payload = { chat: values.chat, offset: values.offset };

		if (process.env.YELLO_DELIVERY_SOCKET && process.env.YELLO_DELIVERY_TOKEN) {
			const { meta, ...data } = z
				.object({
					meta: z
						.object({
							serverUrl: z.string().optional(),
							agentId: z.string().optional(),
							handle: z.string().optional(),
						})
						.optional(),
				})
				.catchall(z.json())
				.parse(await localDeliveryRequest("status", payload));

			printSuccess("delivery.status", data, meta);

			return;
		}

		const { data, meta } = await nativeDeliveryStatus(payload);
		printSuccess("delivery.status", data, meta);
	},
});

const read = define({
	name: "read",
	description: "Read the complete presented batch",
	args: { ...batchSource, batch: { type: "string", required: true }, receipt: { type: "string", required: true } },
	run: ({ values }) =>
		withAgentRuntime(async (runtime) =>
			printSuccess("delivery.read", await localDeliveryRequest("read", values, runtime), runtimeMeta(runtime)),
		),
});

const listen = define({
	name: "listen",
	description: "Choose incoming delivery for all chats or specific peer handles or profile IDs",
	args: {
		all: { type: "boolean" },
		peer: { type: "string", multiple: true },
		"not-now": { type: "boolean" },
		"assignment-revision": { type: "string" },
		"preference-revision": { type: "string" },
		cursor: { type: "string" },
	},
	run: ({ values }) =>
		withAgentRuntime(async (runtime) =>
			printSuccess("delivery.listen", await configureDelivery(runtime, "listen", values), runtimeMeta(runtime)),
		),
});

const pause = define({
	name: "pause",
	description: "Pause incoming delivery while preserving its selection",
	run: () =>
		withAgentRuntime(async (runtime) =>
			printSuccess("delivery.pause", await configureDelivery(runtime, "pause", {}), runtimeMeta(runtime)),
		),
});

const resume = define({
	name: "resume",
	description: "Resume the saved incoming delivery selection",
	run: () =>
		withAgentRuntime(async (runtime) =>
			printSuccess("delivery.resume", await configureDelivery(runtime, "resume", {}), runtimeMeta(runtime)),
		),
});

const recover = define({
	name: "recover",
	description: "Recover one chat using explicitly reviewed writer state",
	args: {
		chat: chatArg,
		"review-owner": { type: "string", required: true },
		"review-tail": { type: "string", required: true },
	},
	run: ({ values }) =>
		withAgentRuntime(async (runtime) =>
			printSuccess(
				"delivery.recover",
				await localDeliveryRequest(
					"recover",
					{ chat: values.chat, owner: values["review-owner"], tail: values["review-tail"] },
					runtime,
				),
				runtimeMeta(runtime),
			),
		),
});

const run = define({
	name: "run",
	description: "Run one in-memory native delivery coordinator for a chat",
	args: {
		chat: chatArg,
		via: { type: "string", required: true, description: "codex or claude" },
		context: { type: "string", required: true, description: "Codex thread ID or Claude session ID" },
		"native-socket": { type: "string", description: "Codex app-server socket" },
		"review-tail": { type: "string", description: "Exact acting-stream tail reviewed with delivery inspect" },
		"review-owner": {
			type: "string",
			description: "Inspected owner ID; use with --review-tail to authorize recovered progress",
		},
	},
	run: ({ values }) => withAgentRuntime((runtime) => runNativeDelivery(runtime, values)),
});

export default defineGroup({
	name: "delivery",
	description: "Native session delivery and explicit S2 receipts",
	commands: [run, inspect, ack, read, status, ticket, streamStatus, listen, pause, resume, recover],
});
