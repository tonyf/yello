import { define } from "gunshi";
import { defineGroup } from "@/commands/group";
import { acknowledgeEvent, readEvent, replyToEvent } from "@/lib/delivery/actions";
import { DeliveryDatabase } from "@/lib/delivery/database";
import { DeliveryFailure } from "@/lib/delivery/errors";
import { ReceiverStore } from "@/lib/delivery/receiver-store";
import { serveReceiver } from "@/lib/delivery/runtime";
import { forgetUnavailableSource } from "@/lib/delivery/source-recovery";
import { printSuccess } from "@/lib/json-output";
import { changeReceiverPreference, routedChats } from "@/lib/session-service";

const receiverArg = { type: "string", required: true, description: "Local receiver ID" } as const;
const batchArg = { type: "string", required: true, description: "Batch ID from the event" } as const;
const revisionArg = { type: "string", required: true, description: "Assignment revision from the event" } as const;

async function withStore<T>(operation: (store: ReceiverStore) => T | Promise<T>) {
	const database = DeliveryDatabase.open();
	try {
		return await operation(new ReceiverStore(database));
	} finally {
		database.close();
	}
}

const status = define({
	name: "status",
	description: "Show local receivers, checkpoints, and queue state",
	args: { receiver: { type: "string" } },
	run: ({ values }) =>
		withStore((store) =>
			printSuccess(
				"delivery.status",
				(values.receiver ? [store.get(values.receiver)] : store.list()).map((state) => ({
					...state,
					head: store.head(state.receiver.id),
					queued: store.depth(state.receiver.id),
					worker: store.worker(state.receiver.id),
					connection: store.connection(state.receiver.id),
					checkpoints: store.checkpoints(state.receiver.id),
					chats: routedChats(store, state.receiver),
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
	description: "Resume this context's saved receiver from its checkpoints",
	args: { receiver: receiverArg },
	run: async ({ values }) => printSuccess("delivery.resume", await changeReceiverPreference(values.receiver, "auto")),
});
const forgetSource = define({
	name: "forget-source",
	description: "Remove an unavailable or invalid chat checkpoint and its unoffered batches from a paused receiver",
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
const read = define({
	name: "read",
	description: "Read the current event's messages using the receiver's captured identity",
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
	description: "Confirm receipt of the current event; this does not confirm external actions",
	args: {
		receiver: receiverArg,
		batch: batchArg,
		revision: revisionArg,
		connection: { type: "string", description: "Connection generation from a readiness probe" },
	},
	run: ({ values }) =>
		withStore((store) =>
			printSuccess(
				"delivery.ack",
				acknowledgeEvent(store, values.receiver, values.batch, {
					receiverId: values.receiver,
					revision: values.revision,
					connectionGeneration: values.connection,
				}),
			),
		),
});
const reply = define({
	name: "reply",
	description: "Send an authorized reply to the current event's chat using the receiver's captured identity",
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
	description: "Resolve the current event of a paused receiver: received to advance, or retry to offer it again",
	args: {
		receiver: receiverArg,
		batch: batchArg,
		action: { type: "string", required: true, description: "received or retry (retry may repeat effects)" },
	},
	run: ({ values }) =>
		withStore((store) => {
			if (values.action !== "received" && values.action !== "retry")
				throw new DeliveryFailure("Use --action received or retry.", "invalid_arguments", "stop");
			store.resolve(values.receiver, values.batch, values.action, Date.now());
			printSuccess("delivery.resolve", {
				receiverId: values.receiver,
				batchId: values.batch,
				action: values.action,
			});
		}),
});
const run = define({
	name: "run",
	description: "Run an enabled Codex receiver in the foreground (started by agent use and hooks)",
	args: { receiver: receiverArg },
	run: ({ values }) => withStore((store) => serveReceiver(store, values.receiver)),
});

export default defineGroup({
	name: "delivery",
	description: "Deliver Yello messages to existing Codex and Claude sessions",
	commands: [status, disable, resume, forgetSource, read, ack, reply, resolve, run],
});
