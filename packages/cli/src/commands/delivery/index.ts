import { define } from "gunshi";
import { defineGroup } from "@/commands/group";
import { HttpDeliveryClient } from "@/lib/delivery/client";
import { codexSocketPath } from "@/lib/delivery/codex-rpc";
import { DeliveryFailure } from "@/lib/delivery/errors";
import { openReceivers, readBatch, requirePending, serveReceiver } from "@/lib/delivery/runtime";
import { claudeConfiguration, startCodexWorker } from "@/lib/delivery/setup";
import type { ReceiverStore } from "@/lib/delivery/store";
import type { Endpoint, Receiver } from "@/lib/delivery/types";
import { printSuccess } from "@/lib/json-output";
import { withAgentRuntime } from "@/lib/runtime";

const receiverArg = { type: "string", required: true, description: "Local receiver ID" } as const;
const batchArg = { type: "string", required: true, description: "Pending batch ID" } as const;
async function withStore<T>(operation: (store: ReceiverStore) => T | Promise<T>) {
	const store = openReceivers();
	try {
		return await operation(store);
	} finally {
		store.close();
	}
}

const enable = define({
	name: "enable",
	description: "Receive this identity's new chat messages in an existing native session",
	args: {
		harness: { type: "string", required: true, description: "codex or claude" },
		session: {
			type: "string",
			description: "Existing native session ID; defaults to the harness session environment variable",
		},
		socket: { type: "string", description: "Existing Codex app-server control socket" },
		replay: {
			type: "boolean",
			default: false,
			description: "Replay retained chat history instead of starting at the current tail",
		},
	},
	run: async ({ values }) => {
		const endpoint = await nativeEndpoint(values);
		await withAgentRuntime(async (runtime) => {
			const receiver: Receiver = {
				id: crypto.randomUUID(),
				serverUrl: runtime.serverUrl,
				runtimeId: runtime.authAgentId,
				identityId: runtime.agent.id,
				handle: runtime.agent.handle,
				endpoint,
				createdAt: Date.now(),
				replay: values.replay,
			};
			const client = new HttpDeliveryClient(receiver, runtime.auth);
			await client.check();
			await withStore(async (store) => {
				store.create(receiver);
				try {
					// Capture the initial tails now, including for Claude before its channel is attached.
					do {
						store.discover(receiver.id, await client.discover(store.get(receiver.id).scanAfter), Date.now());
					} while (!store.get(receiver.id).initialDone);
					const connection =
						endpoint.harness === "codex" ? await startCodexWorker(receiver.id) : claudeConfiguration(receiver);
					printSuccess("delivery.enable", {
						receiver,
						...connection,
						message: setupMessage(endpoint),
					});
				} catch (error) {
					store.disable(receiver.id, {
						state: "needs_attention",
						message: error instanceof Error ? error.message : String(error),
					});
					throw error;
				}
			});
		});
	},
});

function setupMessage(endpoint: Endpoint) {
	return endpoint.harness === "codex"
		? "Worker started. Check delivery status for connection and delivery errors."
		: "Resume this existing Claude session with the generated command to attach its channel. Channels must be enabled by your organization.";
}

async function nativeEndpoint(values: { harness: string; session?: string; socket?: string }): Promise<Endpoint> {
	if (values.harness !== "codex" && values.harness !== "claude")
		throw new DeliveryFailure("Use --harness codex or claude.", "invalid_arguments", "stop");
	const session =
		values.session ?? (values.harness === "codex" ? process.env.CODEX_THREAD_ID : process.env.CLAUDE_CODE_SESSION_ID);
	if (!session || !/^[a-zA-Z0-9_-]{1,128}$/.test(session))
		throw new DeliveryFailure("An existing native session ID is required (--session).", "invalid_arguments", "stop");
	return values.harness === "codex"
		? { harness: "codex", threadId: session, socketPath: await codexSocketPath(values.socket) }
		: { harness: "claude", sessionId: session };
}

const run = define({
	name: "run",
	description: "Run an enabled Codex receiver in the foreground",
	args: { receiver: receiverArg },
	run: ({ values }) => withStore((store) => serveReceiver(store, values.receiver, false)),
});
const channel = define({
	name: "channel",
	description: "Serve a Claude channel over MCP stdio (launched by Claude)",
	args: { receiver: receiverArg },
	run: ({ values }) => withStore((store) => serveReceiver(store, values.receiver, true)),
});
const status = define({
	name: "status",
	description: "Show local receivers and pending delivery state",
	args: { receiver: { type: "string" } },
	run: ({ values }) =>
		withStore((store) =>
			printSuccess(
				"delivery.status",
				(values.receiver ? [store.get(values.receiver)] : store.list()).map((state) => ({
					...state,
					pending: store.pending(state.receiver.id),
					worker: store.worker(state.receiver.id),
				})),
			),
		),
});
const disable = define({
	name: "disable",
	description: "Stop a local receiver and retain its pending batches",
	args: { receiver: receiverArg },
	run: ({ values }) =>
		withStore((store) => {
			store.get(values.receiver);
			store.disable(values.receiver);
			printSuccess("delivery.disable", { receiverId: values.receiver });
		}),
});
const resume = define({
	name: "resume",
	description: "Reenable a receiver using its saved credentials and checkpoints",
	args: { receiver: receiverArg },
	run: ({ values }) =>
		withStore(async (store) => {
			const state = store.get(values.receiver);
			if (state.enabled)
				throw new DeliveryFailure(
					"Receiver is already enabled; run its worker or attach its Claude channel.",
					"receiver_enabled",
					"stop",
				);
			const lock = store.acquire(values.receiver);
			try {
				store.enable(values.receiver);
			} finally {
				lock.release();
			}
			const connection =
				state.receiver.endpoint.harness === "codex"
					? await startCodexWorker(values.receiver)
					: claudeConfiguration(state.receiver);
			printSuccess("delivery.resume", { receiverId: values.receiver, ...connection });
		}),
});
const read = define({
	name: "read",
	description: "Read a pending batch with this receiver's selected credentials",
	args: { receiver: receiverArg, batch: batchArg },
	run: ({ values }) =>
		withStore(async (store) =>
			printSuccess(
				"delivery.read",
				await readBatch(store.get(values.receiver).receiver, requirePending(store, values.receiver, values.batch)),
			),
		),
});
const resolve = define({
	name: "resolve",
	description: "Explicitly resolve an uncertain batch after disabling its receiver",
	args: {
		receiver: receiverArg,
		batch: batchArg,
		action: {
			type: "string",
			required: true,
			description: "received to advance, or retry to reoffer (may repeat effects)",
		},
	},
	run: ({ values }) =>
		withStore((store) => {
			if (values.action !== "received" && values.action !== "retry")
				throw new DeliveryFailure("Use --action received or retry.", "invalid_arguments", "stop");
			store.resolve(values.receiver, values.batch, values.action);
			printSuccess("delivery.resolve", {
				receiverId: values.receiver,
				batchId: values.batch,
				action: values.action,
			});
		}),
});

export default defineGroup({
	name: "delivery",
	description: "Deliver Yello messages to existing Codex and Claude sessions",
	commands: [enable, status, disable, resume, read, resolve, run, channel],
});
