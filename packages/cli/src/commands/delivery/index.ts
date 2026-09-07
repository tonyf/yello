import { define } from "gunshi";
import { defineGroup } from "@/commands/group";
import { readEvent, receiveEvent, replyToEvent } from "@/lib/delivery/actions";
import { DeliveryFailure } from "@/lib/delivery/errors";
import { openReceivers, serveReceiver } from "@/lib/delivery/runtime";
import type { ReceiverStore } from "@/lib/delivery/store";
import { printSuccess } from "@/lib/json-output";
import { withAgentRuntime } from "@/lib/runtime";
import { resolveSessionContext } from "@/lib/session-context";
import { changeReceiverPreference, intendedEndpoint, selectAuthorized, sessionStatus } from "@/lib/session-service";
import { openSessions } from "@/lib/session-store";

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
	description: "Select this identity and enable delivery in the calling native context",
	args: {
		harness: { type: "string", description: "Calling harness: codex or claude" },
		session: { type: "string", description: "Calling native session ID (must match invocation context)" },
		socket: { type: "string", description: "Existing Codex control socket" },
		replay: { type: "boolean", default: false, description: "Replay retained history on first activation" },
	},
	run: async ({ values }) => {
		const context = resolveSessionContext();
		if (
			(values.harness && values.harness !== context.harness) ||
			(values.session && (context.harness === "standalone" || values.session !== context.sessionId))
		)
			throw new DeliveryFailure(
				"Delivery must target the calling execution context.",
				"receiver_session_mismatch",
				"stop",
			);
		const endpoint = intendedEndpoint(context, values.socket);
		if (!endpoint)
			throw new DeliveryFailure(
				"Automatic delivery is unavailable. Use agent use --receive manual.",
				"delivery_unsupported",
				"stop",
			);
		await withAgentRuntime(async (runtime) => {
			const sessions = openSessions();
			try {
				await selectAuthorized(sessions, context, runtime, { preference: "auto", endpoint, replay: values.replay });
				printSuccess("delivery.enable", await sessionStatus(sessions, context, runtime.serverUrl));
			} finally {
				sessions.close();
			}
		});
	},
});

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
	description: "Pause this context's receiver and retain its queued messages",
	args: { receiver: receiverArg },
	run: async ({ values }) =>
		printSuccess("delivery.disable", await changeReceiverPreference(values.receiver, "paused")),
});
const resume = define({
	name: "resume",
	description: "Explicitly resume this context's saved receiver and checkpoints",
	args: { receiver: receiverArg },
	run: async ({ values }) => printSuccess("delivery.resume", await changeReceiverPreference(values.receiver, "auto")),
});
const revisionArg = {
	type: "string",
	description: "Assignment revision from the event (required for assigned receivers)",
} as const;
const read = define({
	name: "read",
	description: "Read a pending event using its captured identity",
	args: { receiver: receiverArg, batch: batchArg, revision: revisionArg },
	run: ({ values }) =>
		withStore(async (store) =>
			printSuccess(
				"delivery.read",
				await readEvent(store, values.receiver, values.batch, {
					receiverId: values.receiver,
					revision: values.revision,
				}),
			),
		),
});
const ack = define({
	name: "ack",
	description: "Confirm receipt of a native event; this does not confirm external actions",
	args: {
		receiver: receiverArg,
		batch: batchArg,
		revision: revisionArg,
		connection: { type: "string", description: "Connection generation from a readiness probe" },
	},
	run: ({ values }) =>
		withStore(async (store) =>
			printSuccess(
				"delivery.ack",
				await receiveEvent(store, values.receiver, values.batch, {
					receiverId: values.receiver,
					revision: values.revision,
					connectionGeneration: values.connection,
				}),
			),
		),
});
const reply = define({
	name: "reply",
	description: "Send an authorized reply to a pending event's chat using its captured identity",
	args: {
		receiver: receiverArg,
		batch: batchArg,
		revision: revisionArg,
		message: { type: "string", required: true, description: "Reply text" },
	},
	run: ({ values }) =>
		withStore(async (store) =>
			printSuccess(
				"delivery.reply",
				await replyToEvent(
					store,
					values.receiver,
					values.batch,
					{ receiverId: values.receiver, revision: values.revision },
					values.message,
				),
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
	commands: [enable, status, disable, resume, read, ack, reply, resolve, run, channel],
});
