import { define } from "gunshi";
import { defineGroup } from "@/commands/group";
import { deliveryIdentity } from "@/lib/delivery/identity";
import { runNativeDelivery } from "@/lib/delivery/runner";
import { CliError, printSuccess } from "@/lib/json-output";
import { type AgentRuntime, runtimeMeta, withAgentRuntime } from "@/lib/runtime";

const chatArg = { type: "string" as const, required: true as const, description: "Chat ID" };
export async function localDeliveryRequest(action: string, body: unknown, runtime?: AgentRuntime) {
	const socket = process.env.YELLO_DELIVERY_SOCKET,
		token = process.env.YELLO_DELIVERY_TOKEN;
	if (!socket || !token)
		throw new CliError(
			"Use the socket and token printed by yello delivery run or supplied in the native envelope.",
			"delivery_coordinator_required",
		);
	runtime?.assertCurrent();
	const response = await fetch(`http://localhost/${action}`, {
		unix: socket,
		method: "POST",
		headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
		body: JSON.stringify({ identity: runtime ? deliveryIdentity(runtime) : undefined, payload: body }),
		signal: AbortSignal.timeout(30000),
	});
	const result = await response.json();
	if (!response.ok) {
		const error = result as { error?: string; message?: string; details?: unknown };
		throw new CliError(
			error.message ?? error.error ?? "Coordinator request failed",
			error.error ?? "delivery_request_failed",
			response.status,
			error.details,
		);
	}
	return result;
}
const inspect = define({
	name: "inspect",
	description: "Inspect durable S2 receipts, recent operations, and writer ownership",
	args: { chat: chatArg },
	run: ({ values }) =>
		withAgentRuntime(async (runtime) =>
			printSuccess("delivery.inspect", await runtime.api.inspectDelivery(values.chat), runtimeMeta(runtime)),
		),
});
const ack = define({
	name: "ack",
	description: "Explicitly acknowledge the currently presented batch",
	args: {
		chat: chatArg,
		batch: { type: "string", required: true },
		receipt: { type: "string", required: true },
		reply: { type: "string" },
	},
	run: ({ values }) =>
		withAgentRuntime(async (runtime) =>
			printSuccess("delivery.ack", await localDeliveryRequest("ack", values, runtime), runtimeMeta(runtime)),
		),
});
const status = define({
	name: "status",
	description: "Inspect the running coordinator, including uncertain operations",
	run: async () => {
		const { meta, ...data } = (await localDeliveryRequest("status", {})) as {
			meta?: ReturnType<typeof runtimeMeta>;
			[key: string]: unknown;
		};
		printSuccess("delivery.status", data, meta);
	},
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
	commands: [run, inspect, ack, status],
});
