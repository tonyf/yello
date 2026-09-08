import { define } from "gunshi";
import { defineGroup } from "@/commands/group";
import { DeliveryActions } from "@/lib/delivery/actions";
import { SESSION_COMMAND_BUDGET_MS } from "@/lib/delivery/constants";
import { DeliveryDatabase } from "@/lib/delivery/database";
import { Journal } from "@/lib/delivery/journal";
import { ResolveAction } from "@/lib/delivery/schemas";
import { recoverSource, resolveBatch } from "@/lib/delivery/source-recovery";
import { deliveryStatus } from "@/lib/delivery/status";
import { serveReceiver } from "@/lib/delivery/worker";
import { CliError, printSuccess } from "@/lib/json-output";
import { resolveSessionContext } from "@/lib/session-context";
import { changeReceiverPreference } from "@/lib/session-service";

const status = define({
	name: "status",
	description: "Show every receiver in this config directory",
	run: ({ rest, positionals, commandPath }) => {
		if (rest.length || positionals.length > commandPath.length)
			throw new CliError("Unexpected positional arguments.", "invalid_arguments");
		printSuccess("delivery.status", deliveryStatus());
	},
});
const disable = define({
	name: "disable",
	description: "Pause this context's receiver and keep its messages",
	args: { receiver: { type: "string", required: true, description: "Receiver ID" } },
	run: async ({ values, rest, positionals, commandPath }) => {
		if (rest.length || positionals.length > commandPath.length)
			throw new CliError("Unexpected positional arguments.", "invalid_arguments");
		const { receiver } = values;
		printSuccess("delivery.disable", await changeReceiverPreference(receiver, "paused"));
	},
});
const resume = define({
	name: "resume",
	description: "Resume this context's receiver",
	args: { receiver: { type: "string", required: true, description: "Receiver ID" } },
	run: async ({ values, rest, positionals, commandPath }) => {
		if (rest.length || positionals.length > commandPath.length)
			throw new CliError("Unexpected positional arguments.", "invalid_arguments");
		const { receiver } = values;
		printSuccess("delivery.resume", await changeReceiverPreference(receiver, "auto"));
	},
});
const reset = define({
	name: "reset",
	description: "Discard the delivery journal when no live handle holds it",
	run: ({ rest, positionals, commandPath }) => {
		if (rest.length || positionals.length > commandPath.length)
			throw new CliError("Unexpected positional arguments.", "invalid_arguments");
		printSuccess(
			"delivery.reset",
			DeliveryDatabase.reset({ deadline: performance.now() + SESSION_COMMAND_BUDGET_MS }),
		);
	},
});
const read = define({
	name: "read",
	description: "Read a delivery batch",
	args: {
		receiver: { type: "string", required: true },
		batch: { type: "string", required: true },
		revision: { type: "string", required: true },
	},
	run: async ({ values, rest, positionals, commandPath }) => {
		if (rest.length || positionals.length > commandPath.length)
			throw new CliError("Unexpected positional arguments.", "invalid_arguments");
		const { receiver, batch, revision } = values;
		const database = DeliveryDatabase.open({ mode: "write" });
		try {
			printSuccess(
				"delivery.read",
				await new DeliveryActions(new Journal(database)).read({
					contextKey: resolveSessionContext().key,
					receiverId: receiver,
					batchId: batch,
					revision,
				}),
			);
		} finally {
			database.close();
		}
	},
});
const ack = define({
	name: "ack",
	description: "Acknowledge a delivery batch or probe",
	args: {
		receiver: { type: "string", required: true },
		batch: { type: "string", required: true },
		revision: { type: "string", required: true },
		connection: { type: "string" },
	},
	run: async ({ values, rest, positionals, commandPath }) => {
		if (rest.length || positionals.length > commandPath.length)
			throw new CliError("Unexpected positional arguments.", "invalid_arguments");
		const { receiver, batch, revision, connection } = values;
		const database = DeliveryDatabase.open({ mode: "write" });
		try {
			printSuccess(
				"delivery.ack",
				await new DeliveryActions(new Journal(database)).ack({
					contextKey: resolveSessionContext().key,
					receiverId: receiver,
					batchId: batch,
					revision,
					connectionGeneration: connection,
				}),
			);
		} finally {
			database.close();
		}
	},
});
const reply = define({
	name: "reply",
	description: "Reply to a delivery batch",
	args: {
		receiver: { type: "string", required: true },
		batch: { type: "string", required: true },
		revision: { type: "string", required: true },
		message: { type: "string", required: true },
	},
	run: async ({ values, rest, positionals, commandPath }) => {
		if (rest.length || positionals.length > commandPath.length)
			throw new CliError("Unexpected positional arguments.", "invalid_arguments");
		const { receiver, batch, revision, message } = values;
		const database = DeliveryDatabase.open({ mode: "write" });
		try {
			printSuccess(
				"delivery.reply",
				await new DeliveryActions(new Journal(database)).reply(
					{ contextKey: resolveSessionContext().key, receiverId: receiver, batchId: batch, revision },
					message,
				),
			);
		} finally {
			database.close();
		}
	},
});
const resolve = define({
	name: "resolve",
	description: "Resolve an outstanding batch",
	args: {
		receiver: { type: "string", required: true },
		batch: { type: "string", required: true },
		action: { type: "string", required: true, description: "received or retry" },
	},
	run: async ({ values, rest, positionals, commandPath }) => {
		if (rest.length || positionals.length > commandPath.length)
			throw new CliError("Unexpected positional arguments.", "invalid_arguments");
		const { receiver, batch, action } = values;
		const parsed = ResolveAction.safeParse(action);
		if (!parsed.success) throw new CliError("Action must be received or retry.", "invalid_arguments");
		const database = DeliveryDatabase.open({ mode: "write" });
		try {
			printSuccess(
				"delivery.resolve",
				resolveBatch(new Journal(database), {
					receiverId: receiver,
					batchId: batch,
					action: parsed.data,
				}),
			);
		} finally {
			database.close();
		}
	},
});
const forgetSource = define({
	name: "forget-source",
	description: "Remove or reset a source checkpoint",
	args: {
		receiver: { type: "string", required: true },
		chat: { type: "string", required: true },
		"reset-to-tail": { type: "boolean", default: false },
	},
	run: async ({ values, rest, positionals, commandPath }) => {
		if (rest.length || positionals.length > commandPath.length)
			throw new CliError("Unexpected positional arguments.", "invalid_arguments");
		const { receiver, chat, "reset-to-tail": resetToTail } = values;
		const database = DeliveryDatabase.open({ mode: "write" });
		try {
			printSuccess(
				"delivery.forget-source",
				await recoverSource(new Journal(database), { receiverId: receiver, chatId: chat, resetToTail }),
			);
		} finally {
			database.close();
		}
	},
});
const run = define({
	name: "run",
	description: "Run a Codex receiver in the foreground",
	args: { receiver: { type: "string", required: true } },
	run: async ({ values, rest, positionals, commandPath }) => {
		if (rest.length || positionals.length > commandPath.length)
			throw new CliError("Unexpected positional arguments.", "invalid_arguments");
		const { receiver } = values;
		await serveReceiver(receiver);
	},
});
export default defineGroup({
	name: "delivery",
	description: "Manage native message delivery",
	commands: [status, disable, resume, reset, read, ack, reply, resolve, forgetSource, run],
});
