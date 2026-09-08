import { define } from "gunshi";
import { defineGroup } from "@/commands/group";
import { readEvent, receiveEvent, replyToEvent } from "@/lib/delivery/actions";
import { DeliveryFailure } from "@/lib/delivery/errors";
import { openReceivers, serveReceiver } from "@/lib/delivery/runtime";
import { forgetUnavailableSource } from "@/lib/delivery/source-recovery";
import type { ReceiverStore } from "@/lib/delivery/store";
import { printSuccess } from "@/lib/json-output";
import { resolveSessionContext } from "@/lib/session-context";
import { changeReceiverPreference } from "@/lib/session-service";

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

const run = define({
	name: "run",
	description: "Run an enabled Codex receiver in the foreground",
	args: { receiver: receiverArg },
	run: ({ values }) => withStore((store) => serveReceiver(store, values.receiver)),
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
					checkpoints: store.checkpoints(state.receiver.id),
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
const forgetSource = define({
	name: "forget-source",
	description: "Remove an unavailable or invalid chat checkpoint and its unsent batches from a paused receiver",
	args: {
		receiver: receiverArg,
		chat: { type: "string", required: true, description: "Affected chat ID from delivery status checkpoints" },
		"reset-to-tail": {
			type: "boolean",
			description: "Skip this chat's existing history by resetting its checkpoint to the current tail",
		},
	},
	run: ({ values }) =>
		withStore(async (store) =>
			printSuccess(
				"delivery.forget-source",
				await forgetUnavailableSource(store, values.receiver, values.chat, values["reset-to-tail"]),
			),
		),
});
const revisionArg = {
	type: "string",
	required: true,
	description: "Assignment revision from the event",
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
			if (resolveSessionContext().key !== store.assertAssigned(values.receiver).assignment.contextKey)
				throw new DeliveryFailure(
					"This receiver belongs to another execution context.",
					"receiver_session_mismatch",
					"stop",
				);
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
	commands: [status, disable, resume, forgetSource, read, ack, reply, resolve, run],
});
